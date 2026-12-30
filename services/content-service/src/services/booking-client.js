import { AppError, HttpStatus, ErrorCodes } from '@getready/errors';

/** Reads a booking as its owner; booking-service's own access rules decide what the caller may see. */
export class BookingClient {
  constructor({ baseUrl = process.env.BOOKING_SERVICE_URL || 'http://localhost:3005', fetchImpl = globalThis.fetch } = {}) {
    this.baseUrl = baseUrl;
    this.fetch = fetchImpl;
  }

  async getOwnedBooking(bookingId, userId) {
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
    return (await res.json())?.data ?? null;
  }
}
