// Glow Wallet at checkout: the cart prices it, checkout charges it once per booking, cancel gives it back.
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { computeCartPricing } from '../../services/cart-service/src/pricing/cart.pricing-engine.js';
import { WalletService } from '../../services/wallet-service/src/services/wallet.service.js';
import { WalletTransactionType } from '../../services/wallet-service/src/models/wallet.enum.js';
import { BookingService } from '../../services/booking-service/src/services/booking.service.js';
import { CancellationEngine } from '../../services/booking-service/src/services/cancellation.engine.js';
import { BOOKING_STATUS } from '../../services/booking-service/src/models/booking.models.js';
import { resolveAccess, ACCESS } from '../../services/api-gateway/src/middleware/accessPolicy.js';

const USER = '65fc8e129182a1048b111001';
const ADDRESS = '65fc8e129182a1048b111002';

const cartWith = (benefits = {}) => ({
  items: [{ itemType: 'SERVICE', refId: 's1', quantity: 1, snapshot: { unitPrice: 4951, mrp: 4951 } }],
  hygieneKit: { count: 1 },
  benefits,
});

describe('cart pricing: Glow Wallet', () => {
  it('pays from the wallet by default and leaves the rest payable (₹1,000 wallet + ₹4,000 online)', () => {
    const pricing = computeCartPricing(cartWith(), { walletBalance: 1000 });
    expect(pricing.grandTotal).toBe(5000);
    expect(pricing.walletDeduction).toBe(1000);
    expect(pricing.payableAmount).toBe(4000);
  });

  it('never takes more than the bill, and nothing when switched off', () => {
    expect(computeCartPricing(cartWith(), { walletBalance: 9000 })).toMatchObject({ walletDeduction: 5000, payableAmount: 0 });
    expect(computeCartPricing(cartWith({ useWallet: false }), { walletBalance: 1000 })).toMatchObject({
      walletDeduction: 0,
      payableAmount: 5000,
    });
  });

  it('is money, not a discount: savings and earned points are unchanged', () => {
    const without = computeCartPricing(cartWith({ useWallet: false }), { walletBalance: 1000 });
    const withWallet = computeCartPricing(cartWith(), { walletBalance: 1000 });
    expect(withWallet.savings).toBe(without.savings);
    expect(withWallet.earnPoints).toBe(without.earnPoints);
  });
});

describe('wallet-service: booking debit and refund', () => {
  let walletRepo;
  let txnRepo;
  let service;
  let ledger;

  beforeEach(() => {
    ledger = [];
    const wallet = { _id: 'w1', userId: USER, balance: 1000 };
    walletRepo = {
      getOrCreateForUser: jest.fn().mockResolvedValue(wallet),
      decrementBalanceIfSufficient: jest.fn().mockImplementation(async (_u, amount) => {
        if (wallet.balance < amount) return null;
        wallet.balance -= amount;
        return { ...wallet };
      }),
      incrementBalance: jest.fn().mockImplementation(async (_u, amount) => {
        wallet.balance += amount;
        return { ...wallet };
      }),
    };
    txnRepo = {
      create: jest.fn().mockImplementation(async (data) => {
        const txn = { _id: `t${ledger.length + 1}`, ...data };
        ledger.push(txn);
        return txn;
      }),
      findBookingTransaction: jest.fn().mockImplementation(async (bookingId, type, category) =>
        ledger.find((t) => t.referenceId === bookingId && t.type === type && t.category === category) ?? null),
    };
    service = new WalletService(walletRepo, txnRepo, {}, null);
  });

  it('charges a booking once, however often checkout retries', async () => {
    await service.debitForBooking(USER, 600, 'bk1', 'GR1');
    await service.debitForBooking(USER, 600, 'bk1', 'GR1');
    expect(walletRepo.decrementBalanceIfSufficient).toHaveBeenCalledTimes(1);
    expect(ledger.filter((t) => t.type === WalletTransactionType.DEBIT)).toHaveLength(1);
  });

  it('refuses to overspend', async () => {
    await expect(service.debitForBooking(USER, 1500, 'bk2')).rejects.toMatchObject({ message: 'Insufficient wallet balance' });
    expect(txnRepo.create).not.toHaveBeenCalled();
  });

  it('refunds once, capped at what was charged, and ignores bookings it never charged', async () => {
    await service.debitForBooking(USER, 600, 'bk1');
    await service.refundForBooking('bk1', 5000);
    await service.refundForBooking('bk1', 5000);
    expect(walletRepo.incrementBalance).toHaveBeenCalledTimes(1);
    expect(walletRepo.incrementBalance).toHaveBeenCalledWith(USER, 600);
    expect(await service.refundForBooking('never-charged')).toBeNull();
  });
});

describe('booking checkout charges the wallet', () => {
  const cart = {
    items: [{ itemType: 'SERVICE', refId: 'svc1', quantity: 1, snapshot: { name: 'Facial', unitPrice: 4951, durationLabel: '45 mins' }, lineTotal: 4951 }],
    hygieneKit: { count: 1 },
    benefits: {},
    pricing: { itemsSubtotal: 4951, hygieneKitTotal: 49, subtotal: 5000, grandTotal: 5000, walletDeduction: 1000, payableAmount: 4000 },
  };
  const body = () => ({
    idempotencyKey: 'key-12345678',
    addressId: ADDRESS,
    scheduledDate: '2030-01-15',
    scheduledStartTime: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    paymentMethod: 'online',
  });
  const makeClients = (overrides = {}) => ({
    getCart: jest.fn().mockResolvedValue(cart),
    getAddress: jest.fn().mockResolvedValue({ id: ADDRESS, addressLine1: 'A-1', city: 'Bhopal', state: 'MP', pincode: '462001' }),
    getMe: jest.fn().mockResolvedValue({ name: 'Asha' }),
    clearCart: jest.fn().mockResolvedValue(null),
    debitWalletForBooking: jest.fn().mockResolvedValue({}),
    ...overrides,
  });
  let service;

  beforeEach(() => {
    service = new BookingService({ findByIdempotencyKey: jest.fn().mockResolvedValue(null) }, {}, {}, {}, null);
    service.createBooking = jest.fn().mockImplementation(async (_owner, data, { serverPricing }) => ({
      _id: 'bk1',
      bookingNumber: 'GR1',
      status: 'PENDING_PAYMENT',
      ...data,
      pricing: serverPricing.pricing,
    }));
  });

  it('records the wallet part, charges only the rest online, and debits the wallet for this booking', async () => {
    const clients = makeClients();
    await service.checkoutFromCart(USER, body(), clients);
    const [, , { serverPricing }] = service.createBooking.mock.calls[0];
    expect(serverPricing.pricing).toMatchObject({ walletDeduction: 1000, payableAmount: 4000 });
    expect(clients.debitWalletForBooking).toHaveBeenCalledWith(USER, { bookingId: 'bk1', bookingNumber: 'GR1', amount: 1000 });
  });

  it('cancels the booking (freeing the slot) when the wallet cannot be charged', async () => {
    service.cancelBooking = jest.fn().mockResolvedValue({});
    const clients = makeClients({ debitWalletForBooking: jest.fn().mockRejectedValue(new Error('Insufficient wallet balance')) });
    await expect(service.checkoutFromCart(USER, body(), clients)).rejects.toMatchObject({ code: 'WALLET_DEBIT_FAILED', statusCode: 409 });
    expect(service.cancelBooking).toHaveBeenCalledWith('bk1', USER, { reason: 'Glow Wallet payment failed' });
    expect(clients.clearCart).not.toHaveBeenCalled();
  });
});

describe('cancelling refunds the wallet part', () => {
  const makeBooking = (status) => ({
    _id: 'bk1',
    bookingNumber: 'GR1',
    accountOwnerId: USER,
    status,
    participants: [{ name: 'Asha' }],
    items: [],
    pricing: { walletDeduction: 1000, payableAmount: 4000 },
    statusHistory: [],
    save: jest.fn().mockResolvedValue(true),
  });
  let walletClient;
  const serviceFor = (booking) =>
    new BookingService({ findById: jest.fn().mockResolvedValue(booking) }, {}, {}, {}, null, walletClient);

  beforeEach(() => {
    walletClient = { refundWalletForBooking: jest.fn().mockResolvedValue({}) };
    jest.spyOn(CancellationEngine, 'calculateFee').mockResolvedValue({ fee: 150, feeWaived: false });
  });

  it('in full when the online part was never paid (payment cancelled or failed)', async () => {
    await serviceFor(makeBooking(BOOKING_STATUS.PENDING_PAYMENT)).cancelBooking('bk1', 'SYSTEM', { reason: 'Payment failed' });
    expect(walletClient.refundWalletForBooking).toHaveBeenCalledWith(USER, { bookingId: 'bk1', amount: 1000 });
  });

  it('net of the cancellation fee for a confirmed booking', async () => {
    await serviceFor(makeBooking(BOOKING_STATUS.CONFIRMED)).cancelBooking('bk1', USER);
    expect(walletClient.refundWalletForBooking).toHaveBeenCalledWith(USER, { bookingId: 'bk1', amount: 850 });
  });

  it('still cancels when the refund call fails (it is replayable)', async () => {
    walletClient.refundWalletForBooking.mockRejectedValue(new Error('wallet down'));
    const result = await serviceFor(makeBooking(BOOKING_STATUS.CONFIRMED)).cancelBooking('bk1', USER);
    expect(result.status).toBe(BOOKING_STATUS.CANCELLED);
  });
});

describe('gateway', () => {
  it('keeps the wallet booking debit/refund off the public API', () => {
    expect(resolveAccess('POST', '/api/v1/wallet/internal/booking-debit')).toBe(ACCESS.ADMIN);
    expect(resolveAccess('POST', '/api/v1/wallet/internal/booking-refund')).toBe(ACCESS.ADMIN);
    expect(resolveAccess('GET', '/api/v1/wallet/me')).toBe(ACCESS.AUTH);
  });
});
