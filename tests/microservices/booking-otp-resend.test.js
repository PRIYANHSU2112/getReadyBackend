import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { BookingService } from '../../services/booking-service/src/services/booking.service.js';
import { BOOKING_STATUS, ITEM_STATUS, ASSIGNMENT_STATUS } from '../../services/booking-service/src/models/booking.models.js';

const BOOKING_ID = '65fc8e129182a1048b111500';
const CUSTOMER_ID = '65fc8e129182a1048b111001';
const BEAUTICIAN_ID = '65fc8e129182a1048b111010';

const customer = { userId: CUSTOMER_ID, role: 'customer' };
const beautician = { userId: BEAUTICIAN_ID, role: 'beautician' };
const admin = { userId: '65fc8e129182a1048b111003', role: 'admin' };
const stranger = { userId: '65fc8e129182a1048b1119ff', role: 'customer' };

function makeBooking(overrides = {}) {
  return {
    _id: { toString: () => BOOKING_ID },
    bookingNumber: 'GRB-0001',
    accountOwnerId: CUSTOMER_ID,
    userId: CUSTOMER_ID,
    status: BOOKING_STATUS.ASSIGNED,
    items: [{ _id: 'item-a', assignedBeauticianId: BEAUTICIAN_ID, status: ITEM_STATUS.ASSIGNED }],
    beauticianAssignments: [
      { beauticianId: BEAUTICIAN_ID, beauticianName: 'A', assignedItemIds: ['item-a'], assignmentStatus: ASSIGNMENT_STATUS.ASSIGNED },
    ],
    statusHistory: [],
    startOtp: '1234',
    startOtpVerified: false,
    startOtpSentAt: null,
    startOtpExpiresAt: null,
    startOtpResendCount: 0,
    endOtp: '5678',
    endOtpVerified: false,
    endOtpSentAt: null,
    endOtpExpiresAt: null,
    endOtpResendCount: 0,
    otpAttempts: 0,
    save: jest.fn().mockResolvedValue(true),
    toObject() {
      return { ...this };
    },
    ...overrides,
  };
}

describe('Booking OTP resend', () => {
  let bookingRepo;
  let publisher;
  let service;
  let booking;

  const build = (overrides) => {
    booking = makeBooking(overrides);
    bookingRepo.findById.mockResolvedValue(booking);
    return booking;
  };

  beforeEach(() => {
    bookingRepo = { findById: jest.fn() };
    publisher = { publish: jest.fn().mockResolvedValue(true) };
    service = new BookingService(bookingRepo, {}, {}, {}, publisher);
    build();
  });

  describe('authorization', () => {
    it('refuses a caller unrelated to the booking', async () => {
      await expect(service.resendOtp(BOOKING_ID, { type: 'START' }, stranger)).rejects.toThrow(/not found/i);
      expect(booking.save).not.toHaveBeenCalled();
    });

    it('lets the customer, the assigned beautician and an admin trigger it', async () => {
      for (const actor of [customer, beautician, admin]) {
        build();
        await expect(service.resendOtp(BOOKING_ID, { type: 'START' }, actor)).resolves.toBeTruthy();
      }
    });

    it('never returns the new code to the beautician', async () => {
      const result = await service.resendOtp(BOOKING_ID, { type: 'START' }, beautician);
      expect(result.booking.startOtp).toBeUndefined();
      expect(result.booking.endOtp).toBeUndefined();
    });

    it('does return it to the customer, who has to read it out', async () => {
      const result = await service.resendOtp(BOOKING_ID, { type: 'START' }, customer);
      expect(result.booking.startOtp).toMatch(/^\d{4}$/);
    });
  });

  describe('issuing a new code', () => {
    it('replaces the code, stamps an expiry and counts the resend', async () => {
      const result = await service.resendOtp(BOOKING_ID, { type: 'START' }, customer);

      expect(booking.startOtp).toMatch(/^\d{4}$/);
      expect(booking.startOtpSentAt).toBeInstanceOf(Date);
      expect(booking.startOtpExpiresAt.getTime()).toBeGreaterThan(Date.now());
      expect(booking.startOtpResendCount).toBe(1);
      expect(result.resendsRemaining).toBe(4);
      expect(booking.save).toHaveBeenCalled();
    });

    it('publishes the code for delivery, never returning it in the beautician view', async () => {
      await service.resendOtp(BOOKING_ID, { type: 'START' }, beautician);
      expect(publisher.publish).toHaveBeenCalledWith(
        'booking.otp_resent',
        expect.anything(),
        expect.objectContaining({ userId: CUSTOMER_ID, otpType: 'START', otp: booking.startOtp }),
      );
    });

    it('rejects an unknown type', async () => {
      await expect(service.resendOtp(BOOKING_ID, { type: 'MIDDLE' }, customer)).rejects.toThrow(/type must be/i);
    });
  });

  describe('rate limiting and abuse protection', () => {
    it('refuses a second resend inside the cooldown', async () => {
      await service.resendOtp(BOOKING_ID, { type: 'START' }, customer);
      await expect(service.resendOtp(BOOKING_ID, { type: 'START' }, customer)).rejects.toThrow(/Please wait \d+s/);
      expect(booking.startOtpResendCount).toBe(1);
    });

    it('allows another once the cooldown has passed', async () => {
      build({ startOtpResendCount: 1, startOtpSentAt: new Date(Date.now() - 61_000) });
      await expect(service.resendOtp(BOOKING_ID, { type: 'START' }, customer)).resolves.toBeTruthy();
      expect(booking.startOtpResendCount).toBe(2);
    });

    it('caps the total number of resends', async () => {
      build({ startOtpResendCount: 5, startOtpSentAt: new Date(Date.now() - 600_000) });
      await expect(service.resendOtp(BOOKING_ID, { type: 'START' }, customer)).rejects.toThrow(/Resend limit reached/i);
      expect(booking.save).not.toHaveBeenCalled();
    });

    it('does not let a resend clear a lock-out from wrong guesses', async () => {
      build({ otpAttempts: 5 });
      await expect(service.resendOtp(BOOKING_ID, { type: 'START' }, customer)).rejects.toThrow(/Too many incorrect/i);
      expect(booking.save).not.toHaveBeenCalled();
    });

    it('tracks start and end counters separately', async () => {
      build({ startOtpVerified: true, status: BOOKING_STATUS.STARTED, startOtpResendCount: 5 });
      await service.resendOtp(BOOKING_ID, { type: 'END' }, customer);
      expect(booking.endOtpResendCount).toBe(1);
      expect(booking.startOtpResendCount).toBe(5);
    });
  });

  describe('lifecycle guards', () => {
    it.each([BOOKING_STATUS.COMPLETED, BOOKING_STATUS.CANCELLED])('refuses on a %s booking', async (status) => {
      build({ status });
      await expect(service.resendOtp(BOOKING_ID, { type: 'START' }, customer)).rejects.toThrow(/Cannot resend/i);
    });

    it('refuses a start resend once the service has started', async () => {
      build({ startOtpVerified: true, status: BOOKING_STATUS.STARTED });
      await expect(service.resendOtp(BOOKING_ID, { type: 'START' }, customer)).rejects.toThrow(/already started/i);
    });

    it('refuses an end resend before the service has started', async () => {
      await expect(service.resendOtp(BOOKING_ID, { type: 'END' }, customer)).rejects.toThrow(/not started yet/i);
    });

    it('refuses an end resend once closed out', async () => {
      build({ startOtpVerified: true, endOtpVerified: true, status: BOOKING_STATUS.SERVICES_COMPLETED });
      await expect(service.resendOtp(BOOKING_ID, { type: 'END' }, customer)).rejects.toThrow(/already closed out/i);
    });
  });

  describe('expiry', () => {
    it('rejects a start OTP that has expired', async () => {
      build({ startOtpExpiresAt: new Date(Date.now() - 1000) });
      await expect(service.verifyStartOtp(BOOKING_ID, '1234', beautician)).rejects.toThrow(/expired/i);
    });

    it('accepts one that is still inside its window', async () => {
      build({ startOtpExpiresAt: new Date(Date.now() + 60_000) });
      await expect(service.verifyStartOtp(BOOKING_ID, '1234', beautician)).resolves.toBeTruthy();
    });

    it('leaves a never-resent booking without an expiry (the visit may be days away)', async () => {
      expect(booking.startOtpExpiresAt).toBeNull();
      await expect(service.verifyStartOtp(BOOKING_ID, '1234', beautician)).resolves.toBeTruthy();
    });

    it('still rejects a wrong code inside the window and counts the attempt', async () => {
      build({ startOtpExpiresAt: new Date(Date.now() + 60_000) });
      await expect(service.verifyStartOtp(BOOKING_ID, '9999', beautician)).rejects.toThrow(/Invalid Start OTP/i);
      expect(booking.otpAttempts).toBe(1);
    });
  });
});
