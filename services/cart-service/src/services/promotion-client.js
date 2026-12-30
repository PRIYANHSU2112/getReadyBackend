import axios from 'axios';
import { logger } from '@getready/logger';
import { AppError, HttpStatus, ErrorCodes } from '@getready/errors';
import { config } from '../config/index.js';

/**
 * Coupon codes are priced by catalog-service's Promotion engine (decision D4),
 * which is authoritative for eligibility, per-user limits and the discount amount.
 */
export class PromotionClient {
  constructor(baseUrl = config.catalogServiceUrl) {
    this.client = axios.create({
      baseURL: baseUrl,
      timeout: 5000,
    });
  }

  /**
   * @returns {Promise<{ code: string, discountAmount: number, name?: string }>}
   * @throws {AppError} with the Promotion engine's message when the code cannot be applied
   */
  async quoteCart({ code, userId, items, cartAmount }) {
    try {
      const response = await this.client.post(
        '/api/v1/offers/quote',
        { code, scope: 'CART', userId: String(userId), items, cartAmount },
        { headers: { 'x-user-id': String(userId) } },
      );
      return response.data?.data;
    } catch (err) {
      if (err.response) {
        const status = err.response.status;
        const message = err.response.data?.error?.message || 'This coupon cannot be applied';
        throw new AppError(message, status >= 500 ? HttpStatus.BAD_GATEWAY : HttpStatus.BAD_REQUEST, ErrorCodes.CART_BENEFIT_CONFLICT);
      }
      logger.error({ err: err.message, code }, 'Could not reach the Promotion engine for a coupon quote');
      throw new AppError('Coupons are temporarily unavailable. Please try again.', HttpStatus.SERVICE_UNAVAILABLE, ErrorCodes.SERVICE_UNAVAILABLE);
    }
  }
}

export const promotionClient = new PromotionClient();
export default promotionClient;
