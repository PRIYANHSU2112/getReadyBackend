import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import 'express-async-errors';
import supertest from 'supertest';
import express from 'express';
import { BookingService } from '../../services/booking-service/src/services/booking.service.js';
import { BookingController } from '../../services/booking-service/src/controllers/booking.controllers.js';
import { CancellationEngine } from '../../services/booking-service/src/services/cancellation.engine.js';
import { BOOKING_STATUS, ITEM_STATUS } from '../../services/booking-service/src/models/booking.models.js';
import {
  isProfessionalDelayed,
  resolveBookingAccess,
  BOOKING_ACCESS,
} from '../../services/booking-service/src/services/booking.access.js';

const OWNER = 'cust-owner';
const STRANGER = 'cust-stranger';
const BEAUTICIAN = 'beautician-1';
const OTHER_BEAUTICIAN = 'beautician-2';

const owner = { userId: OWNER, role: 'customer' };
const stranger = { userId: STRANGER, role: 'customer' };
const assignedBeautician = { userId: BEAUTICIAN, role: 'beautician' };
const otherBeautician = { userId: OTHER_BEAUTICIAN, role: 'beautician' };
const admin = { userId: 'admin-1', role: 'admin' };

function makeBooking(overrides = {}) {
  return {
    _id: 'bk_1',
    bookingNumber: 'GR001',
    userId: OWNER,
    accountOwnerId: OWNER,
    status: BOOKING_STATUS.ASSIGNED,
    startOtp: '1234',
    endOtp: '5678',
    otpAttempts: 0,
    scheduledStartTime: new Date(Date.now() + 24 * 3600 * 1000),
    beauticianAssignments: [{ beauticianId: BEAUTICIAN, beauticianName: 'Pooja' }],
    participants: [{ name: 'Ananya' }],
    items: [
      { _id: 'i1', serviceName: 'Facial', status: ITEM_STATUS.ASSIGNED, assignedBeauticianId: BEAUTICIAN, totalPrice: 799 },
    ],
    pricing: { payableAmount: 799, cashbackEarned: 0, pointsEarned: 0 },
    statusHistory: [],
    save: jest.fn().mockResolvedValue(true),
    ...overrides,
  };
}

describe('S8: booking ownership & OTP exposure', () => {
  let bookingRepo;
  let service;
  let booking;
  let feeSpy;

  beforeEach(() => {
    booking = makeBooking();
    bookingRepo = { findById: jest.fn().mockImplementation(async () => booking) };
    const outboxRepo = { create: jest.fn().mockResolvedValue({}) };
    const slotRepo = { atomicReleaseSeat: jest.fn().mockResolvedValue(true) };
    service = new BookingService(bookingRepo, slotRepo, outboxRepo, {}, null);
    feeSpy = jest.spyOn(CancellationEngine, 'calculateFee').mockResolvedValue({
      fee: 100, feeWaived: false, waiveReason: null, message: 'fee',
    });
  });

  afterEach(() => {
    feeSpy.mockRestore();
  });

  describe('reading a booking', () => {
    it("returns 404 for another customer's booking (no id probing)", async () => {
      await expect(service.getBookingForActor('bk_1', stranger)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('returns 404 for a beautician who is not assigned', async () => {
      await expect(service.getBookingForActor('bk_1', otherBeautician)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('returns 404 when there is no identity at all', async () => {
      await expect(service.getBookingForActor('bk_1', { userId: null, role: '' })).rejects.toMatchObject({ statusCode: 404 });
    });

    it('shows the owner the start OTP but not the end OTP before the service starts', async () => {
      const view = await service.getBookingForActor('bk_1', owner);
      expect(view.startOtp).toBe('1234');
      expect(view.endOtp).toBeUndefined();
    });

    it('shows the owner the end OTP once the service has started', async () => {
      booking = makeBooking({ status: BOOKING_STATUS.SERVICES_COMPLETED });
      const view = await service.getBookingForActor('bk_1', owner);
      expect(view.endOtp).toBe('5678');
    });

    it('never shows either OTP to the assigned beautician', async () => {
      booking = makeBooking({ status: BOOKING_STATUS.IN_PROGRESS });
      const view = await service.getBookingForActor('bk_1', assignedBeautician);
      expect(view.startOtp).toBeUndefined();
      expect(view.endOtp).toBeUndefined();
      expect(view.bookingNumber).toBe('GR001');
    });

    it('shows admins the full booking', async () => {
      const view = await service.getBookingForActor('bk_1', admin);
      expect(view.startOtp).toBe('1234');
      expect(view.endOtp).toBe('5678');
    });
  });

  describe('cancelling', () => {
    it("does not let a customer cancel someone else's booking", async () => {
      await expect(service.cancelBooking('bk_1', STRANGER, {}, stranger)).rejects.toMatchObject({ statusCode: 404 });
      expect(booking.save).not.toHaveBeenCalled();
    });

    it('does not let the assigned beautician cancel the booking', async () => {
      await expect(service.cancelBooking('bk_1', BEAUTICIAN, {}, assignedBeautician)).rejects.toMatchObject({ statusCode: 403 });
      expect(booking.save).not.toHaveBeenCalled();
    });

    it('lets the owner cancel before the service starts and hides the end OTP in the response', async () => {
      const result = await service.cancelBooking('bk_1', OWNER, { reason: 'Plans changed' }, owner);
      expect(result.status).toBe(BOOKING_STATUS.CANCELLED);
      expect(result.cancellation.cancelledBy).toBe(OWNER);
      expect(result.endOtp).toBeUndefined();
    });

    it('refuses an owner cancellation once the service has started', async () => {
      booking = makeBooking({ status: BOOKING_STATUS.IN_PROGRESS });
      await expect(service.cancelBooking('bk_1', OWNER, {}, owner))
        .rejects.toMatchObject({ statusCode: 409, code: 'BOOKING_INVALID_STATE' });
    });

    it('refuses to cancel a completed booking', async () => {
      booking = makeBooking({ status: BOOKING_STATUS.COMPLETED });
      await expect(service.cancelBooking('bk_1', OWNER, {}, owner)).rejects.toMatchObject({ statusCode: 409 });
    });
  });

  describe('S13: cancellation fee waiver is decided server-side', () => {
    it('ignores a client-supplied isDelayed flag', async () => {
      await service.cancelBooking('bk_1', OWNER, { reason: 'x', isDelayed: true }, owner);
      expect(feeSpy).toHaveBeenCalledWith(expect.anything(), { isDelayed: false });
    });

    it('waives when the professional really is late (start + grace passed, not started)', async () => {
      booking = makeBooking({ scheduledStartTime: new Date(Date.now() - 30 * 60 * 1000) });
      await service.cancelBooking('bk_1', OWNER, {}, owner);
      expect(feeSpy).toHaveBeenCalledWith(expect.anything(), { isDelayed: true });
    });

    it('isProfessionalDelayed respects the grace period and started bookings', () => {
      const now = Date.now();
      const tenMinAgo = new Date(now - 10 * 60 * 1000);
      const thirtyMinAgo = new Date(now - 30 * 60 * 1000);
      expect(isProfessionalDelayed({ status: BOOKING_STATUS.ASSIGNED, scheduledStartTime: tenMinAgo }, { now })).toBe(false);
      expect(isProfessionalDelayed({ status: BOOKING_STATUS.ASSIGNED, scheduledStartTime: thirtyMinAgo }, { now })).toBe(true);
      expect(isProfessionalDelayed({ status: BOOKING_STATUS.STARTED, scheduledStartTime: thirtyMinAgo }, { now })).toBe(false);
    });
  });

  describe('service OTPs and completion (only the assigned beautician or an admin)', () => {
    it('does not let the customer start their own booking with the OTP they hold', async () => {
      await expect(service.verifyStartOtp('bk_1', '1234', owner)).rejects.toMatchObject({ statusCode: 403 });
      expect(booking.status).toBe(BOOKING_STATUS.ASSIGNED);
    });

    it('does not let an unassigned beautician start the booking', async () => {
      await expect(service.verifyStartOtp('bk_1', '1234', otherBeautician)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('lets the assigned beautician start with the correct OTP, without revealing OTPs back', async () => {
      const result = await service.verifyStartOtp('bk_1', '1234', assignedBeautician);
      expect(result.status).toBe(BOOKING_STATUS.STARTED);
      expect(result.startOtp).toBeUndefined();
      expect(result.endOtp).toBeUndefined();
    });

    it('locks OTP verification after 5 wrong attempts (no brute force of a 4-digit code)', async () => {
      for (let i = 0; i < 5; i += 1) {
        await expect(service.verifyStartOtp('bk_1', '0000', assignedBeautician))
          .rejects.toMatchObject({ statusCode: 401, code: 'OTP_INVALID' });
      }
      expect(booking.otpAttempts).toBe(5);
      await expect(service.verifyStartOtp('bk_1', '1234', assignedBeautician))
        .rejects.toMatchObject({ statusCode: 429, code: 'OTP_MAX_ATTEMPTS' });
    });

    it('does not let the customer self-complete (end OTP) to trigger cashback and points', async () => {
      booking = makeBooking({
        status: BOOKING_STATUS.SERVICES_COMPLETED,
        items: [{ _id: 'i1', status: ITEM_STATUS.COMPLETED, assignedBeauticianId: BEAUTICIAN }],
      });
      await expect(service.verifyEndOtp('bk_1', '5678', owner)).rejects.toMatchObject({ statusCode: 403 });
      expect(booking.status).toBe(BOOKING_STATUS.SERVICES_COMPLETED);
    });

    it('does not let the customer mark service items complete', async () => {
      booking = makeBooking({ status: BOOKING_STATUS.STARTED });
      await expect(service.completeServiceItem('bk_1', 'i1', OWNER, null, owner)).rejects.toMatchObject({ statusCode: 403 });
    });

    it('lets the assigned beautician complete with the end OTP', async () => {
      booking = makeBooking({
        status: BOOKING_STATUS.SERVICES_COMPLETED,
        items: [{ _id: 'i1', status: ITEM_STATUS.COMPLETED, assignedBeauticianId: BEAUTICIAN, totalPrice: 799 }],
      });
      const result = await service.verifyEndOtp('bk_1', '5678', assignedBeautician);
      expect(result.status).toBe(BOOKING_STATUS.COMPLETED);
      expect(result.endOtp).toBeUndefined();
    });
  });

  describe('HTTP layer (real BookingController, identity from gateway headers)', () => {
    let app;

    beforeEach(() => {
      const controller = new BookingController(service, null);
      app = express();
      app.use(express.json());
      app.get('/api/v1/bookings/:id', controller.getById);
      app.post('/api/v1/bookings/:id/cancel', controller.cancel);
      app.post('/api/v1/bookings/:id/start-otp/verify', controller.verifyStartOtp);
      app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ code: err.code }));
    });

    it("GET another user's booking → 404", async () => {
      const res = await supertest(app).get('/api/v1/bookings/bk_1').set('x-user-id', STRANGER).set('x-user-role', 'customer');
      expect(res.status).toBe(404);
    });

    it('GET own booking → 200 without the end OTP', async () => {
      const res = await supertest(app).get('/api/v1/bookings/bk_1').set('x-user-id', OWNER).set('x-user-role', 'customer');
      expect(res.status).toBe(200);
      expect(res.body.data.startOtp).toBe('1234');
      expect(res.body.data.endOtp).toBeUndefined();
    });

    it("POST cancel on another user's booking → 404", async () => {
      const res = await supertest(app).post('/api/v1/bookings/bk_1/cancel').set('x-user-id', STRANGER).set('x-user-role', 'customer').send({ reason: 'x' });
      expect(res.status).toBe(404);
    });

    it('POST start-otp as the booking owner → 403', async () => {
      const res = await supertest(app).post('/api/v1/bookings/bk_1/start-otp/verify').set('x-user-id', OWNER).set('x-user-role', 'customer').send({ otp: '1234' });
      expect(res.status).toBe(403);
    });
  });

  it('resolveBookingAccess matches owner by accountOwnerId or userId', () => {
    expect(resolveBookingAccess({ accountOwnerId: 'a', userId: 'b' }, { userId: 'a', role: 'customer' })).toBe(BOOKING_ACCESS.OWNER);
    expect(resolveBookingAccess({ accountOwnerId: 'a', userId: 'b' }, { userId: 'b', role: 'customer' })).toBe(BOOKING_ACCESS.OWNER);
    expect(resolveBookingAccess({ accountOwnerId: 'a', userId: 'b' }, { userId: 'c', role: 'customer' })).toBeNull();
  });
});
