// R0: server-priced checkout, payment bound to the booking, generated slots, cancel preview, profile allow-list.
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { BookingService } from '../../services/booking-service/src/services/booking.service.js';
import { generateWorkingHourSlots } from '../../services/booking-service/src/services/slot.service.js';
import { PaymentService } from '../../services/payment-service/src/services/payment.service.js';
import { ReviewService } from '../../services/content-service/src/services/review.service.js';
import { BookingClient } from '../../services/payment-service/src/services/booking-client.js';
import { SELF_EDITABLE_FIELDS } from '../../services/user-service/src/controllers/user.controller.js';
import { resolveAccess, ACCESS } from '../../services/api-gateway/src/middleware/accessPolicy.js';

const USER = '65fc8e129182a1048b111001';
const ADDRESS = '65fc8e129182a1048b111002';
const MEMBER = '65fc8e129182a1048b111003';

const cart = {
  items: [
    {
      itemType: 'SERVICE',
      refId: 'svc1',
      quantity: 2,
      forMemberId: null,
      snapshot: { name: 'Hydra Facial', unitPrice: 999, extraCharge: 0, durationLabel: '45 mins' },
      lineTotal: 1998,
    },
    {
      itemType: 'PACKAGE',
      refId: 'pkg1',
      quantity: 1,
      forMemberId: MEMBER,
      forMember: { name: 'Riya', relationship: 'Sister' },
      snapshot: { name: 'Glow Pack', unitPrice: 1799, extraCharge: 100, durationLabel: '90-120 mins' },
      lineTotal: 1899,
    },
  ],
  hygieneKit: { hygieneKitId: 'kit1', title: 'Kit', count: 2 },
  benefits: { couponCode: 'GLOW10' },
  pricing: { itemsSubtotal: 3897, hygieneKitTotal: 98, subtotal: 3995, couponDiscount: 300, pointsDeduction: 0, cashbackDeduction: 0, grandTotal: 3695, savings: 800, earnPoints: 369 },
};

function makeClients(overrides = {}) {
  return {
    getCart: jest.fn().mockResolvedValue(cart),
    getAddress: jest.fn().mockResolvedValue({ id: ADDRESS, label: 'HOME', addressLine1: 'A-1', city: 'Bhopal', state: 'MP', pincode: '462001' }),
    getMe: jest.fn().mockResolvedValue({ name: 'Asha', phone: '+919000000001' }),
    clearCart: jest.fn().mockResolvedValue(null),
    ...overrides,
  };
}

const future = () => new Date(Date.now() + 24 * 3600 * 1000).toISOString();

describe('POST /bookings/checkout (checkoutFromCart)', () => {
  let service;
  beforeEach(() => {
    service = new BookingService({ findByIdempotencyKey: jest.fn().mockResolvedValue(null) }, {}, {}, {}, null);
    service.createBooking = jest.fn().mockImplementation(async (_owner, data) => ({ id: 'bk1', ...data }));
  });

  it('prices only from the server cart and passes serverPricing internally', async () => {
    const clients = makeClients();
    await service.checkoutFromCart(
      USER,
      { idempotencyKey: 'key-12345678', addressId: ADDRESS, scheduledDate: '2026-11-02', scheduledStartTime: future(), paymentMethod: 'online' },
      clients,
    );

    const [owner, data, internal] = service.createBooking.mock.calls[0];
    expect(owner).toBe(USER);
    expect(internal.serverPricing.pricing).toMatchObject({ payableAmount: 3695, couponDiscount: 300, hygieneKitTotal: 98, pointsEarned: 369 });
    expect(internal.serverPricing.items).toEqual([
      expect.objectContaining({ serviceId: 'svc1', unitPrice: 999, quantity: 2, totalPrice: 1998, forMemberId: USER }),
      expect.objectContaining({ serviceId: 'pkg1', unitPrice: 1899, quantity: 1, totalPrice: 1899, forMemberId: MEMBER }),
    ]);
    expect(data.participants.map((p) => p.customerProfileId)).toEqual([USER, MEMBER]);
    expect(data.addressId).toBe(ADDRESS);
    expect(data.couponCode).toBe('GLOW10');
    expect(data.paymentMethod).toBe('online');
    // 2×45 + 90 minutes
    expect(new Date(data.scheduledEndTime) - new Date(data.scheduledStartTime)).toBe(180 * 60 * 1000);
    expect(clients.clearCart).toHaveBeenCalledWith(USER);
  });

  it('carries a custom package\'s selected services into the booking and sizes the visit from them', async () => {
    const customCart = {
      ...cart,
      items: [{
        itemType: 'PACKAGE',
        refId: 'pkgCustom',
        quantity: 1,
        forMemberId: null,
        packageMeta: { packageType: 'CUSTOM', selectCount: 2 },
        selectedServices: [
          { serviceId: 'sA', name: 'Eyebrow shaping', durationMin: 20 },
          { serviceId: 'sB', name: 'Body massage', durationMin: 40 },
        ],
        snapshot: { name: 'Bliss Package', unitPrice: 999, extraCharge: 0, durationLabel: '60-90 mins' },
        lineTotal: 999,
      }],
    };
    await service.checkoutFromCart(
      USER,
      { idempotencyKey: 'key-12345678', addressId: ADDRESS, scheduledDate: '2026-11-02', scheduledStartTime: future(), paymentMethod: 'cod' },
      makeClients({ getCart: jest.fn().mockResolvedValue(customCart) }),
    );

    const [, data, internal] = service.createBooking.mock.calls[0];
    expect(internal.serverPricing.items).toEqual([
      expect.objectContaining({
        packageType: 'CUSTOM',
        durationMinutes: 60,
        selectedServices: [
          { serviceId: 'sA', name: 'Eyebrow shaping', durationMin: 20 },
          { serviceId: 'sB', name: 'Body massage', durationMin: 40 },
        ],
      }),
    ]);
    expect(new Date(data.scheduledEndTime) - new Date(data.scheduledStartTime)).toBe(60 * 60 * 1000);
  });

  it('rejects an empty cart, a past time, and another user\'s idempotency key', async () => {
    const body = { idempotencyKey: 'key-12345678', addressId: ADDRESS, scheduledDate: '2026-11-02', scheduledStartTime: future(), paymentMethod: 'cod' };
    await expect(service.checkoutFromCart(USER, body, makeClients({ getCart: jest.fn().mockResolvedValue({ items: [] }) })))
      .rejects.toMatchObject({ code: 'CART_EMPTY' });
    await expect(service.checkoutFromCart(USER, { ...body, scheduledStartTime: '2020-01-01T00:00:00Z' }, makeClients()))
      .rejects.toMatchObject({ statusCode: 400 });

    service.bookingRepo.findByIdempotencyKey.mockResolvedValue({ id: 'other', accountOwnerId: 'someone-else' });
    await expect(service.checkoutFromCart(USER, body, makeClients())).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('returns the existing booking on a retried idempotency key without re-reading the cart', async () => {
    service.bookingRepo.findByIdempotencyKey.mockResolvedValue({ id: 'bk-existing', accountOwnerId: USER });
    const clients = makeClients();
    const result = await service.checkoutFromCart(USER, { idempotencyKey: 'key-12345678', addressId: ADDRESS, scheduledStartTime: future() }, clients);
    expect(result.id).toBe('bk-existing');
    expect(clients.getCart).not.toHaveBeenCalled();
  });

  it('an address the user does not own fails the checkout', async () => {
    const notFound = Object.assign(new Error('Address not found'), { statusCode: 404 });
    await expect(
      service.checkoutFromCart(USER, { idempotencyKey: 'key-12345678', addressId: ADDRESS, scheduledStartTime: future() }, makeClients({ getAddress: jest.fn().mockRejectedValue(notFound) })),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(service.createBooking).not.toHaveBeenCalled();
  });
});

describe('payment bound to the booking amount', () => {
  const repo = {
    create: jest.fn().mockImplementation((data) => ({ _id: 'pay1', ...data })),
    findByIdempotencyKey: jest.fn().mockResolvedValue(null),
  };
  const config = { keyId: 'rzp_test_mock', keySecret: 'mock_secret', webhookSecret: 'mock_webhook_secret' };

  it('charges the booking payable amount, ignoring the client amount', async () => {
    const bookingClient = { getPayableAmount: jest.fn().mockResolvedValue(3695) };
    const service = new PaymentService(repo, null, config, false, bookingClient);
    await service.createOrder({ userId: USER, bookingId: 'bk1', amount: 1 });
    expect(bookingClient.getPayableAmount).toHaveBeenCalledWith('bk1', USER);
    expect(repo.create).toHaveBeenLastCalledWith(expect.objectContaining({ amount: 3695 }));
  });

  it('BookingClient refuses bookings that are not awaiting payment', async () => {
    const respond = (status, data) => jest.fn().mockResolvedValue({ status, ok: status < 400, json: async () => ({ data }) });
    await expect(new BookingClient({ fetchImpl: respond(200, { status: 'CONFIRMED', pricing: { payableAmount: 500 } }) }).getPayableAmount('b', USER))
      .rejects.toMatchObject({ code: 'BOOKING_NOT_PAYABLE' });
    await expect(new BookingClient({ fetchImpl: respond(404, null) }).getPayableAmount('b', USER))
      .rejects.toMatchObject({ statusCode: 404 });
    await expect(new BookingClient({ fetchImpl: respond(200, { status: 'PENDING_PAYMENT', pricing: { payableAmount: 3695 } }) }).getPayableAmount('b', USER))
      .resolves.toBe(3695);
  });
});

describe('generated slots from working hours (D12)', () => {
  const settings = { workingHoursStart: '09:00', workingHoursEnd: '12:00', slotIntervalMinutes: 60, minLeadTimeMinutes: 120 };

  it('builds IST slots inside working hours', () => {
    const slots = generateWorkingHourSlots('2030-01-15', settings, new Date('2030-01-01T00:00:00Z'));
    expect(slots.map((s) => s.startAt.toISOString())).toEqual([
      '2030-01-15T03:30:00.000Z', // 09:00 IST
      '2030-01-15T04:30:00.000Z',
      '2030-01-15T05:30:00.000Z',
    ]);
    expect(slots.every((s) => s._id === null && s.generated)).toBe(true);
  });

  it('skips times inside the minimum lead time and rejects bad dates', () => {
    // now = 08:00 IST; lead 2h → first bookable start is 10:00 IST
    const slots = generateWorkingHourSlots('2030-01-15', settings, new Date('2030-01-15T02:30:00Z'));
    expect(slots[0].startAt.toISOString()).toBe('2030-01-15T04:30:00.000Z');
    expect(generateWorkingHourSlots('15-01-2030', settings)).toEqual([]);
  });
});

describe('gateway and profile rules', () => {
  it('raw POST /bookings is admin-only; checkout, slots browse and hold are for signed-in users', () => {
    expect(resolveAccess('POST', '/api/v1/bookings')).toBe(ACCESS.ADMIN);
    expect(resolveAccess('POST', '/api/v1/bookings/checkout')).toBe(ACCESS.AUTH);
    expect(resolveAccess('GET', '/api/v1/slots/available')).toBe(ACCESS.AUTH);
    expect(resolveAccess('POST', '/api/v1/slots/hold')).toBe(ACCESS.AUTH);
    expect(resolveAccess('POST', '/api/v1/slots')).toBe(ACCESS.ADMIN);
    expect(resolveAccess('GET', '/api/v1/bookings/abc/cancel-preview')).toBe(ACCESS.AUTH);
  });

  it('a customer can only edit profile fields on /users/me (S3)', () => {
    expect(SELF_EDITABLE_FIELDS).toEqual(['name', 'email', 'gender', 'dob', 'languages']);
    for (const forbidden of ['role', 'status', 'isActive', 'password', 'phone']) {
      expect(SELF_EDITABLE_FIELDS).not.toContain(forbidden);
    }
  });
});

describe('membership payment (F6) and identity (S11)', () => {
  const config = { keyId: 'rzp_test_mock', keySecret: 'mock_secret', webhookSecret: 'mock_webhook_secret' };
  const makeRepo = () => ({
    create: jest.fn().mockImplementation((data) => ({ _id: 'pay1', ...data })),
    findByIdempotencyKey: jest.fn().mockResolvedValue(null),
  });

  it('charges the plan price from membership-service and links the subscription server-side', async () => {
    const repo = makeRepo();
    const membershipClient = { getPayableAmount: jest.fn().mockResolvedValue(499), activate: jest.fn() };
    const service = new PaymentService(repo, null, config, false, null, membershipClient);
    await service.createOrder({ userId: USER, subscriptionId: 'SUB-1', amount: 1, metadata: { note: 'x' } });
    expect(membershipClient.getPayableAmount).toHaveBeenCalledWith('SUB-1', USER);
    expect(repo.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ amount: 499, metadata: { note: 'x', subscriptionId: 'SUB-1' } }),
    );
  });

  it('ignores a client-sent metadata.subscriptionId', async () => {
    const repo = makeRepo();
    const service = new PaymentService(repo, null, config, false, null, { getPayableAmount: jest.fn() });
    await service.createOrder({ userId: USER, amount: 10, metadata: { subscriptionId: 'SUB-VICTIM' } });
    expect(repo.create).toHaveBeenLastCalledWith(expect.objectContaining({ amount: 10, metadata: {} }));
  });

  it('membership controller never takes the user from the body or query', async () => {
    const { MembershipController } = await import('../../services/membership-service/src/controllers/membership.controller.js');
    const membershipService = { subscribe: jest.fn().mockResolvedValue({}), getMyStatus: jest.fn().mockResolvedValue({}) };
    const ctrl = new MembershipController(membershipService);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await ctrl.subscribe({ headers: { 'x-user-id': USER }, body: { userId: 'someone-else', planCode: 'P' }, query: {} }, res);
    expect(membershipService.subscribe).toHaveBeenCalledWith(expect.objectContaining({ userId: USER }));
  });
});

describe('customer reviews (S12)', () => {
  const OWNER = '65fc8e129182a1048b111001';
  const completed = {
    status: 'COMPLETED',
    participants: [{ name: 'Asha Verma' }],
    items: [{ serviceId: '65fc8e129182a1048b111010', serviceName: 'Facial', assignedBeauticianId: '65fc8e129182a1048b111020' }],
  };
  const make = (booking, createImpl) => {
    const repo = { create: createImpl ?? jest.fn().mockImplementation(async (d) => d) };
    const bookingClient = { getOwnedBooking: jest.fn().mockResolvedValue(booking) };
    return { repo, bookingClient, service: new ReviewService(repo, null, bookingClient) };
  };
  const body = { bookingId: '65fc8e129182a1048b111030', serviceId: '65fc8e129182a1048b111010', rating: 5, comment: 'Great' };

  it('links the review to the caller, booking, service and beautician, held for moderation', async () => {
    const { service, repo, bookingClient } = make(completed);
    const review = await service.createForCustomer(OWNER, body);
    expect(bookingClient.getOwnedBooking).toHaveBeenCalledWith(body.bookingId, OWNER);
    expect(String(review.userId)).toBe(OWNER);
    expect(String(review.serviceId)).toBe(body.serviceId);
    expect(String(review.beauticianId)).toBe('65fc8e129182a1048b111020');
    expect(review).toMatchObject({ status: 'PENDING', userName: 'Asha', serviceName: 'Facial' });
    expect(repo.create).toHaveBeenCalledTimes(1);
  });

  it('refuses unfinished bookings and services that are not on the booking', async () => {
    await expect(make({ ...completed, status: 'CONFIRMED' }).service.createForCustomer(OWNER, body)).rejects.toMatchObject({ code: 'BOOKING_NOT_COMPLETED' });
    await expect(make(completed).service.createForCustomer(OWNER, { ...body, serviceId: '65fc8e129182a1048b111999' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('turns a duplicate (booking, service) review into 409', async () => {
    const { service } = make(completed, jest.fn().mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 })));
    await expect(service.createForCustomer(OWNER, body)).rejects.toMatchObject({ code: 'REVIEW_ALREADY_EXISTS' });
  });
});
