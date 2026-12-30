import { AppError, HttpStatus, ErrorCodes } from '@getready/errors';

const PAYABLE_STATUSES = new Set(['PENDING_PAYMENT', 'PAYMENT_PROCESSING']);

/** Reads a booking as its owner, so booking-service's own access rules decide visibility. */
export class BookingClient {
  constructor({ baseUrl = process.env.BOOKING_SERVICE_URL || 'http://localhost:3005', fetchImpl = globalThis.fetch } = {}) {
    this.baseUrl = baseUrl;
    this.fetch = fetchImpl;
  }

  /** Returns the amount (INR) the owner must pay for this booking, or throws. */
  async getPayableAmount(bookingId, userId) {
    return (await this.getBookingCharge(bookingId, userId)).amount;
  }

  /**
   * What the owner owes now: the booking itself while it awaits payment (purpose BOOKING),
   * or services added during the visit that are still unpaid (purpose ADD_ON).
   */
  async getBookingCharge(bookingId, userId) {
    let res;
    try {
      res = await this.fetch(`${this.baseUrl}/api/v1/bookings/${encodeURIComponent(bookingId)}`, {
        headers: { 'x-user-id': String(userId), 'x-user-role': 'customer' },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new AppError('Booking service unavailable, please retry', HttpStatus.SERVICE_UNAVAILABLE, 'SERVICE_UNAVAILABLE');
    }
    if (res.status === 403 || res.status === 404) {
      throw new AppError('Booking not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    }
    if (!res.ok) {
      throw new AppError('Booking service failed, please retry', HttpStatus.BAD_GATEWAY, 'UPSTREAM_ERROR');
    }
    const booking = (await res.json())?.data;
    const addOnDue = Number(booking?.additionalPayment?.amount);
    if (booking && booking.additionalPayment?.status === 'PENDING' && addOnDue > 0) {
      return { amount: addOnDue, purpose: 'ADD_ON' };
    }
    if (!booking || !PAYABLE_STATUSES.has(booking.status)) {
      throw new AppError('This booking is not awaiting payment', HttpStatus.CONFLICT, 'BOOKING_NOT_PAYABLE');
    }
    const amount = Number(booking.pricing?.payableAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new AppError('Nothing to pay for this booking', HttpStatus.CONFLICT, 'BOOKING_NOT_PAYABLE');
    }
    return { amount, purpose: 'BOOKING' };
  }
}
