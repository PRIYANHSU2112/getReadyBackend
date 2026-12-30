import { logger } from '@getready/logger';

const TIMEOUT_MS = Number(process.env.INTERNAL_HTTP_TIMEOUT_MS || 8000);

/** user-service owns referrals; wallet-service only pays the rewards it is told about. */
export class UserClient {
  constructor({ baseUrl = process.env.USER_SERVICE_URL || 'http://localhost:3002', fetchImpl = globalThis.fetch } = {}) {
    this.baseUrl = baseUrl;
    this.fetch = fetchImpl;
  }

  async #post(path, body) {
    const res = await this.fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-role': 'system' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`user-service ${path} responded ${res.status}`);
    return (await res.json())?.data ?? null;
  }

  /** {eligible, referrerId, refereeId, referrerAmount, refereeAmount} or {eligible: false}. */
  claimReferralReward({ refereeId, bookingId, bookingValue }) {
    return this.#post('/api/v1/users/internal/referral-reward/claim', { refereeId, bookingId, bookingValue });
  }

  async markReferralRewardCredited(refereeId) {
    try {
      await this.#post('/api/v1/users/internal/referral-reward/credited', { refereeId });
    } catch (err) {
      // Money is already paid; only the "Credited" label lags. A replayed event fixes it.
      logger.warn({ err: err.message, refereeId }, 'Could not mark referral reward credited');
    }
  }
}
