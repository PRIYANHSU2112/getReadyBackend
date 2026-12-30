import { AppError, HttpStatus, ErrorCodes } from '@getready/errors';

/** Internal calls to membership-service for subscription payments (F6). */
export class MembershipClient {
  constructor({ baseUrl = process.env.MEMBERSHIP_SERVICE_URL || 'http://localhost:3011', fetchImpl = globalThis.fetch } = {}) {
    this.baseUrl = baseUrl;
    this.fetch = fetchImpl;
  }

  async #call(path, { method = 'GET', userId, body } = {}) {
    try {
      return await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(userId ? { 'x-user-id': String(userId), 'x-user-role': 'customer' } : { 'x-user-role': 'internal' }),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new AppError('Membership service unavailable, please retry', HttpStatus.SERVICE_UNAVAILABLE, 'SERVICE_UNAVAILABLE');
    }
  }

  /** The plan price of the owner's pending subscription. */
  async getPayableAmount(subscriptionId, userId) {
    const res = await this.#call(`/api/v1/memberships/subscriptions/${encodeURIComponent(subscriptionId)}/payable`, { userId });
    const body = await res.json().catch(() => null);
    if (res.status === 404) throw new AppError('Subscription not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    if (!res.ok) {
      throw new AppError(body?.error?.message || 'Subscription cannot be paid', res.status === 409 ? HttpStatus.CONFLICT : HttpStatus.BAD_GATEWAY, body?.error?.code || 'UPSTREAM_ERROR');
    }
    return Number(body?.data?.amount);
  }

  /** Activates after a verified payment; membership-service makes this idempotent. */
  async activate({ subscriptionId, paymentId, paymentOrderId }) {
    const res = await this.#call('/api/v1/memberships/webhook-activate', {
      method: 'POST',
      body: { subscriptionId, paymentId, paymentOrderId },
    });
    if (!res.ok) throw new Error(`membership activation failed with ${res.status}`);
  }
}
