import { AppError, HttpStatus, ErrorCodes } from '@getready/errors';

const TIMEOUT_MS = Number(process.env.INTERNAL_HTTP_TIMEOUT_MS || 8000);

/**
 * Service-to-service reads for checkout. Calls go over the internal network with the
 * gateway-verified user id, so cart-service and user-service apply their own ownership rules.
 */
export class CheckoutClients {
  constructor({
    cartUrl = process.env.CART_SERVICE_URL || 'http://localhost:3006',
    userUrl = process.env.USER_SERVICE_URL || 'http://localhost:3002',
    walletUrl = process.env.WALLET_SERVICE_URL || 'http://localhost:3008',
    catalogUrl = process.env.CATALOG_SERVICE_URL || 'http://localhost:3004',
    paymentUrl = process.env.PAYMENT_SERVICE_URL || 'http://localhost:3007',
    beauticianUrl = process.env.BEAUTICIAN_SERVICE_URL || 'http://localhost:3003',
    contentUrl = process.env.CONTENT_SERVICE_URL || 'http://localhost:3010',
    fetchImpl = globalThis.fetch,
  } = {}) {
    this.cartUrl = cartUrl;
    this.userUrl = userUrl;
    this.walletUrl = walletUrl;
    this.catalogUrl = catalogUrl;
    this.paymentUrl = paymentUrl;
    this.beauticianUrl = beauticianUrl;
    this.contentUrl = contentUrl;
    this.fetch = fetchImpl;
  }

  async #request(baseUrl, path, userId, { method = 'GET', notFound, body } = {}) {
    let res;
    try {
      res = await this.fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          'x-user-id': String(userId),
          'x-user-role': 'customer',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new AppError('A required service is unavailable, please retry', HttpStatus.SERVICE_UNAVAILABLE, 'SERVICE_UNAVAILABLE');
    }
    if (res.status === 404 && notFound) throw notFound;
    if (!res.ok) {
      throw new AppError('A required service failed, please retry', HttpStatus.BAD_GATEWAY, 'UPSTREAM_ERROR');
    }
    const payload = await res.json();
    return payload?.data ?? null;
  }

  getCart(userId) {
    return this.#request(this.cartUrl, '/api/v1/cart', userId);
  }

  clearCart(userId) {
    return this.#request(this.cartUrl, '/api/v1/cart', userId, { method: 'DELETE' });
  }

  getMe(userId) {
    return this.#request(this.userUrl, '/api/v1/users/me', userId);
  }

  async getCustomerSummary(userId) {
    if (!userId) return null;
    try {
      const me = await this.getMe(userId);
      if (!me) return null;
      return {
        name: me.name || me.fullName || null,
        avatar: me.profileImage?.url || me.profileImageUrl || me.avatar || me.avatarUrl || null,
      };
    } catch {
      return null;
    }
  }

  /** Best-effort lookup of a beautician's profile photo from beautician-service or user-service. */
  async getBeauticianPhoto(beauticianId) {
    if (!beauticianId) return null;
    const extractPhoto = (data) =>
      data?.profilePhoto?.url ||
      data?.profileImage?.url ||
      data?.profileImageUrl ||
      data?.user?.avatar ||
      data?.avatarUrl ||
      data?.avatar ||
      data?.photoUrl ||
      null;
    const tryFetch = async (url, headers = {}) => {
      try {
        const res = await this.fetch(url, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(2500),
        });
        if (!res.ok) return null;
        const payload = await res.json();
        return extractPhoto(payload?.data ?? payload);
      } catch {
        return null;
      }
    };
    return (
      (await tryFetch(`${this.beauticianUrl}/api/v1/beauticians/me`, {
        'x-user-id': String(beauticianId),
        'x-user-role': 'beautician',
      })) ||
      (await tryFetch(`${this.beauticianUrl}/api/v1/beauticians/${encodeURIComponent(beauticianId)}`, {
        'x-user-id': String(beauticianId),
        'x-user-role': 'admin',
      })) ||
      (await tryFetch(`${this.userUrl}/api/v1/users/me`, {
        'x-user-id': String(beauticianId),
        'x-user-role': 'beautician',
      })) ||
      (await tryFetch(`${this.userUrl}/api/v1/users/${encodeURIComponent(beauticianId)}`, {
        'x-user-id': String(beauticianId),
        'x-user-role': 'admin',
      }))
    );
  }

  /** Best-effort lookup of a service/package thumbnail from catalog-service. */
  async getCatalogThumbnail(refId, itemType = 'SERVICE') {
    if (!refId) return null;
    const path = itemType === 'PACKAGE'
      ? `/api/v1/packages/${encodeURIComponent(refId)}`
      : `/api/v1/services/${encodeURIComponent(refId)}`;
    try {
      const res = await this.fetch(`${this.catalogUrl}${path}`, {
        method: 'GET',
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) return null;
      const payload = await res.json();
      const doc = payload?.data ?? payload;
      return doc?.thumbnail?.url || doc?.images?.[0]?.url || null;
    } catch {
      return null;
    }
  }

  /** Best-effort lookup of customer review for a completed booking from content-service. */
  async getBookingReview(bookingId) {
    if (!bookingId) return null;
    try {
      const res = await this.fetch(
        `${this.contentUrl}/api/v1/reviews?bookingId=${encodeURIComponent(bookingId)}&status=APPROVED&limit=1`,
        {
          method: 'GET',
          headers: { 'x-user-role': 'admin' },
          signal: AbortSignal.timeout(2500),
        },
      );
      if (!res.ok) return null;
      const payload = await res.json();
      const items = payload?.data?.items ?? payload?.data ?? payload?.items ?? [];
      const r = Array.isArray(items) ? items[0] : null;
      if (!r || !r.rating) return null;
      return {
        rating: Number(r.rating),
        comment: r.comment || null,
        title: r.title || null,
        reviewerName: r.userName || null,
        createdAt: r.createdAt || null,
      };
    } catch {
      return null;
    }
  }

  /** user-service scopes the lookup to the owner, so another user's address is a 404. */
  getAddress(userId, addressId) {
    return this.#request(this.userUrl, `/api/v1/addresses/${encodeURIComponent(addressId)}`, userId, {
      notFound: new AppError('Address not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND),
    });
  }

  /**
   * A service as sold right now, for pricing a mid-visit add-on. Only approved, active
   * services can be added (same rule as the cart), so the price is never taken from the app.
   */
  async getBookableService(userId, serviceId) {
    const notFound = new AppError('This service is not available to add', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    const service = await this.#request(this.catalogUrl, `/api/v1/services/${encodeURIComponent(serviceId)}`, userId, { notFound });
    if (!service || service.isActive === false || service.deletedAt || (service.status ?? 'APPROVED') !== 'APPROVED') {
      throw notFound;
    }
    return service;
  }

  /** Charges the Glow Wallet part of a booking; wallet-service makes it idempotent per booking. */
  debitWalletForBooking(userId, { bookingId, bookingNumber = null, amount }) {
    return this.#request(this.walletUrl, '/api/v1/wallet/internal/booking-debit', userId, {
      method: 'POST',
      body: { userId: String(userId), bookingId: String(bookingId), bookingNumber, amount },
    });
  }

  /** Refunds a cancelled booking's online-paid part into the Glow Wallet (idempotent per booking). */
  creditCancelledBookingToWallet(userId, { bookingId, bookingNumber = null, amount }) {
    return this.#request(this.walletUrl, '/api/v1/wallet/internal/booking-cancel-credit', userId, {
      method: 'POST',
      body: { userId: String(userId), bookingId: String(bookingId), bookingNumber, amount },
    });
  }

  /** Refunds a cancelled booking's online payment to its original source (idempotent per booking). */
  refundBookingPayment(userId, { bookingId, amount, reason = 'Booking cancelled' }) {
    return this.#request(this.paymentUrl, '/api/v1/payments/internal/booking-refund', userId, {
      method: 'POST',
      body: { bookingId: String(bookingId), amount, reason },
    });
  }

  /** Returns a booking's wallet part (capped at `amount`); a no-op when nothing was charged. */
  refundWalletForBooking(userId, { bookingId, amount = null }) {
    return this.#request(this.walletUrl, '/api/v1/wallet/internal/booking-refund', userId, {
      method: 'POST',
      body: { bookingId: String(bookingId), amount },
    });
  }
}
