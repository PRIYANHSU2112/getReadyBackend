import { describe, it, expect, jest } from '@jest/globals';
import { BookingService } from '../../services/booking-service/src/services/booking.service.js';
import { BookingConsumer } from '../../services/booking-service/src/events/booking.consumer.js';

function fakeBooking(status) {
  return {
    _id: { toString: () => 'b1' },
    bookingNumber: 'GR-1',
    accountOwnerId: 'u1',
    userId: 'u1',
    status,
    paymentStatus: 'PENDING',
    paymentId: null,
    statusHistory: [],
    save: jest.fn().mockResolvedValue(undefined),
  };
}

function serviceWith(booking) {
  const publisher = { publish: jest.fn().mockResolvedValue({}) };
  const service = new BookingService({}, {}, {}, {}, publisher);
  service.getById = jest.fn().mockResolvedValue(booking);
  return { service, publisher };
}

describe('Booking confirmation after online payment', () => {
  it('the payment consumer calls a method BookingService actually has', () => {
    expect(typeof BookingService.prototype.confirmBooking).toBe('function');
    expect(BookingConsumer).toBeDefined();
  });

  it('moves a PENDING_PAYMENT booking to CONFIRMED and PAID', async () => {
    const booking = fakeBooking('PENDING_PAYMENT');
    const { service, publisher } = serviceWith(booking);

    await service.confirmBooking('b1', { paymentId: 'p1' });

    expect(booking.status).toBe('CONFIRMED');
    expect(booking.paymentStatus).toBe('PAID');
    expect(booking.paymentId).toBe('p1');
    expect(booking.save).toHaveBeenCalledTimes(1);
    expect(publisher.publish).toHaveBeenCalledWith('booking.confirmed', 'BookingConfirmed', expect.objectContaining({ bookingId: 'b1' }));
  });

  it('is a no-op for a booking that is already confirmed (event redelivery)', async () => {
    const booking = fakeBooking('CONFIRMED');
    const { service, publisher } = serviceWith(booking);

    await service.confirmBooking('b1', { paymentId: 'p1' });

    expect(booking.save).not.toHaveBeenCalled();
    expect(publisher.publish).not.toHaveBeenCalled();
  });

  it('does not revive a cancelled booking', async () => {
    const booking = fakeBooking('CANCELLED');
    const { service } = serviceWith(booking);

    await service.confirmBooking('b1', { paymentId: 'p1' });

    expect(booking.status).toBe('CANCELLED');
    expect(booking.save).not.toHaveBeenCalled();
  });
});
