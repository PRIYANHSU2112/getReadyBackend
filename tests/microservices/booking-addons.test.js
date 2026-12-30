// Live visit: "I'm ready", mid-visit add-ons (customer approves a beautician's proposal) and the
// payment gate that keeps the End OTP locked until added services are paid.
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { BookingService } from '../../services/booking-service/src/services/booking.service.js';
import { BookingConsumer } from '../../services/booking-service/src/events/booking.consumer.js';
import { BookingClient } from '../../services/payment-service/src/services/booking-client.js';
import { BOOKING_STATUS, ITEM_STATUS } from '../../services/booking-service/src/models/booking.models.js';
import { BOOKING_ACCESS, toBookingView } from '../../services/booking-service/src/services/booking.access.js';

const OWNER = 'cust-1';
const BEAUTICIAN = 'beautician-1';
const owner = { userId: OWNER, role: 'customer' };
const beautician = { userId: BEAUTICIAN, role: 'beautician' };

function makeBooking(overrides = {}) {
  return {
    _id: 'bk1',
    bookingNumber: 'GR1',
    accountOwnerId: OWNER,
    userId: OWNER,
    status: BOOKING_STATUS.STARTED,
    startOtp: '1111',
    endOtp: '2222',
    otpAttempts: 0,
    participants: [{ _id: 'p1', customerProfileId: OWNER, name: 'Asha' }],
    beauticianAssignments: [{ beauticianId: BEAUTICIAN, beauticianName: 'Pooja', status: 'STARTED' }],
    items: [{ _id: 'i1', serviceName: 'Facial', status: ITEM_STATUS.COMPLETED, assignedBeauticianId: BEAUTICIAN, totalPrice: 999 }],
    pricing: { servicesSubtotal: 999, subtotal: 1048, payableAmount: 1048 },
    addOnRequests: [],
    additionalPayment: { amount: 0, paidAmount: 0, status: 'NONE' },
    statusHistory: [],
    save: jest.fn().mockResolvedValue(true),
    ...overrides,
  };
}

describe('live visit: ready, add-ons and the End OTP payment gate', () => {
  let booking;
  let clients;
  let service;

  beforeEach(() => {
    booking = makeBooking();
    clients = {
      getBookableService: jest.fn().mockResolvedValue({ name: 'Head Massage', discountedPrice: 399, price: 499, durationMinMinutes: 20 }),
      debitWalletForBooking: jest.fn().mockResolvedValue({}),
    };
    service = new BookingService({ findById: jest.fn().mockImplementation(async () => booking) }, {}, {}, {}, null, clients);
  });

  it('"I\'m ready" is recorded once, and only before the visit starts', async () => {
    booking = makeBooking({ status: BOOKING_STATUS.ASSIGNED });
    await service.markCustomerReady('bk1', owner);
    const first = booking.customerReadyAt;
    await service.markCustomerReady('bk1', owner);
    expect(booking.customerReadyAt).toBe(first);
    expect(booking.save).toHaveBeenCalledTimes(1);

    booking = makeBooking({ status: BOOKING_STATUS.STARTED });
    await expect(service.markCustomerReady('bk1', owner)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('a customer\'s add is priced from the catalog, joins the visit, and locks the End OTP until paid', async () => {
    booking = makeBooking({ status: BOOKING_STATUS.SERVICES_COMPLETED });
    const view = await service.proposeAddOns('bk1', ['svc-massage'], owner);

    expect(clients.getBookableService).toHaveBeenCalledWith(OWNER, 'svc-massage');
    expect(booking.items).toHaveLength(2);
    expect(booking.items[1]).toMatchObject({ serviceName: 'Head Massage', totalPrice: 399, status: ITEM_STATUS.STARTED, assignedBeauticianId: BEAUTICIAN });
    expect(booking.additionalPayment).toMatchObject({ amount: 399, status: 'PENDING' });
    expect(booking.pricing).toMatchObject({ addOnsTotal: 399, servicesSubtotal: 1398 });
    // New work to do: back in progress, and the customer no longer sees the End OTP.
    expect(booking.status).toBe(BOOKING_STATUS.IN_PROGRESS);
    expect(view.endOtp).toBeUndefined();
  });

  it('a beautician\'s proposal waits for the customer; only one at a time', async () => {
    await service.proposeAddOns('bk1', ['svc-massage'], beautician);
    expect(booking.items).toHaveLength(1);
    expect(booking.additionalPayment.status).toBe('NONE');
    await expect(service.proposeAddOns('bk1', ['svc-other'], beautician)).rejects.toMatchObject({ code: 'ADD_ON_PENDING' });

    booking.addOnRequests[0]._id = 'req1';
    // The beautician can't approve their own proposal.
    await expect(service.respondToAddOn('bk1', 'req1', 'APPROVE', beautician)).rejects.toMatchObject({ statusCode: 403 });
    await service.respondToAddOn('bk1', 'req1', 'APPROVE', owner);
    expect(booking.items).toHaveLength(2);
    expect(booking.additionalPayment).toMatchObject({ amount: 399, status: 'PENDING' });
  });

  it('a declined proposal changes nothing', async () => {
    await service.proposeAddOns('bk1', ['svc-massage'], beautician);
    booking.addOnRequests[0]._id = 'req1';
    await service.respondToAddOn('bk1', 'req1', 'DECLINE', owner);
    expect(booking.addOnRequests[0].status).toBe('DECLINED');
    expect(booking.items).toHaveLength(1);
    expect(booking.additionalPayment.status).toBe('NONE');
  });

  it('End OTP is refused while added services are unpaid; cash collected by the beautician unlocks it', async () => {
    await service.proposeAddOns('bk1', ['svc-massage'], owner);
    booking.items[1].status = ITEM_STATUS.COMPLETED;
    await expect(service.verifyEndOtp('bk1', '2222', beautician)).rejects.toMatchObject({ code: 'ADDITIONAL_PAYMENT_PENDING' });

    // Only the beautician can confirm cash.
    await expect(service.markAddOnCashCollected('bk1', owner)).rejects.toMatchObject({ statusCode: 403 });
    await service.markAddOnCashCollected('bk1', beautician);
    expect(booking.additionalPayment).toMatchObject({ amount: 0, paidAmount: 399, status: 'PAID', method: 'CASH' });
    // Paid: the customer sees the End OTP again; the beautician never does.
    expect(toBookingView(booking, BOOKING_ACCESS.OWNER).endOtp).toBe('2222');
    expect(toBookingView(booking, BOOKING_ACCESS.BEAUTICIAN).endOtp).toBeUndefined();
  });

  it('pays from the wallet with a per-amount reference; a failed debit keeps the gate closed', async () => {
    await service.proposeAddOns('bk1', ['svc-massage'], owner);
    clients.debitWalletForBooking.mockRejectedValueOnce(new Error('Insufficient wallet balance'));
    await expect(service.payAddOnsFromWallet('bk1', owner)).rejects.toMatchObject({ code: 'WALLET_DEBIT_FAILED' });
    expect(booking.additionalPayment.status).toBe('PENDING');

    await service.payAddOnsFromWallet('bk1', owner);
    expect(clients.debitWalletForBooking).toHaveBeenLastCalledWith(OWNER, { bookingId: 'bk1-addon-0', bookingNumber: 'GR1', amount: 399 });
    expect(booking.additionalPayment).toMatchObject({ status: 'PAID', method: 'WALLET' });
  });

  it('an online ADD_ON payment settles the gate only when it covers the pending amount', async () => {
    await service.proposeAddOns('bk1', ['svc-massage'], owner);
    await service.confirmBooking('bk1', { paymentId: 'pay1', purpose: 'ADD_ON', amount: 100 });
    expect(booking.additionalPayment.status).toBe('PENDING');
    await service.confirmBooking('bk1', { paymentId: 'pay2', purpose: 'ADD_ON', amount: 399 });
    expect(booking.additionalPayment).toMatchObject({ status: 'PAID', method: 'ONLINE', reference: 'pay2' });
  });

  it('services can only be added while the visit is in progress', async () => {
    booking = makeBooking({ status: BOOKING_STATUS.ASSIGNED });
    await expect(service.proposeAddOns('bk1', ['svc-massage'], owner)).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('payment wiring for add-ons', () => {
  it('payment-service charges the pending add-on amount, tagged ADD_ON', async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({ data: { status: 'IN_PROGRESS', pricing: { payableAmount: 1048 }, additionalPayment: { status: 'PENDING', amount: 399 } } }),
    });
    await expect(new BookingClient({ fetchImpl }).getBookingCharge('bk1', OWNER)).resolves.toEqual({ amount: 399, purpose: 'ADD_ON' });
  });

  it('a failed add-on payment never cancels the visit', async () => {
    let handler;
    const eventConsumer = { subscribe: jest.fn().mockImplementation(async (_q, _keys, fn) => { handler = fn; }) };
    const bookingService = { cancelBooking: jest.fn(), confirmBooking: jest.fn() };
    const consumer = new BookingConsumer(eventConsumer, bookingService);
    consumer.idempotency = { process: async (_id, _type, fn) => fn() };
    await consumer.start();

    await handler({ eventId: 'e1', eventType: 'PaymentFailed', data: { bookingId: 'bk1', purpose: 'ADD_ON' } });
    expect(bookingService.cancelBooking).not.toHaveBeenCalled();
    await handler({ eventId: 'e2', eventType: 'PaymentFailed', data: { bookingId: 'bk1', purpose: 'BOOKING' } });
    expect(bookingService.cancelBooking).toHaveBeenCalledTimes(1);
  });
});
