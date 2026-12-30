import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import crypto from 'crypto';
import supertest from 'supertest';
import { PaymentService } from '../../services/payment-service/src/services/payment.service.js';
import { PaymentStatus } from '../../services/payment-service/src/models/payment.model.js';
import { createApp as createPaymentApp } from '../../services/payment-service/src/app.js';
import { WalletService } from '../../services/wallet-service/src/services/wallet.service.js';
import {
  WalletTransactionCategory,
  WalletTransactionStatus,
} from '../../services/wallet-service/src/models/wallet.enum.js';

const MOCK_CONFIG = { keyId: 'rzp_test_mock_key', keySecret: 'mock_secret', webhookSecret: 'mock_webhook_secret' };
const OWNER = '65fc8e129182a1048b111002';
const OTHER_USER = '65fc8e129182a1048b111999';

const sign = (secret, payload) => crypto.createHmac('sha256', secret).update(payload).digest('hex');
const checkoutSignature = (orderId, paymentId, secret = MOCK_CONFIG.keySecret) => sign(secret, `${orderId}|${paymentId}`);

describe('S4: payment verification (payment-service)', () => {
  let repo;
  let publisher;
  let service;
  let pendingPayment;

  beforeEach(() => {
    pendingPayment = {
      _id: '65fc8e129182a1048b111777',
      userId: OWNER,
      bookingId: '65fc8e129182a1048b111333',
      amount: 499,
      currency: 'INR',
      status: PaymentStatus.PENDING,
      paymentMethod: 'RAZORPAY',
      razorpayOrderId: 'order_test_123',
    };
    repo = {
      create: jest.fn().mockImplementation((data) => ({ _id: '65fc8e129182a1048b111777', ...data })),
      findByRazorpayOrderId: jest.fn().mockResolvedValue(pendingPayment),
      findByIdempotencyKey: jest.fn().mockResolvedValue(null),
      findById: jest.fn().mockResolvedValue(pendingPayment),
      claimPendingAsSuccess: jest.fn().mockImplementation(async (_orderId, set) => ({
        ...pendingPayment,
        status: PaymentStatus.SUCCESS,
        ...set,
      })),
      markPendingAsFailed: jest.fn().mockResolvedValue({ ...pendingPayment, status: PaymentStatus.FAILED }),
      save: jest.fn(),
    };
    publisher = { publishDomainEvent: jest.fn().mockResolvedValue(true) };
    service = new PaymentService(repo, publisher, MOCK_CONFIG, false);
  });

  it('accepts a valid HMAC signature and publishes PaymentSucceeded once', async () => {
    const result = await service.verifyPayment({
      orderId: 'order_test_123',
      paymentId: 'pay_test_123',
      signature: checkoutSignature('order_test_123', 'pay_test_123'),
      userId: OWNER,
    });

    expect(result.status).toBe(PaymentStatus.SUCCESS);
    expect(repo.claimPendingAsSuccess).toHaveBeenCalledTimes(1);
    expect(publisher.publishDomainEvent).toHaveBeenCalledTimes(1);
    expect(publisher.publishDomainEvent).toHaveBeenCalledWith(
      'PaymentSucceeded',
      expect.objectContaining({ paymentId: pendingPayment._id, razorpayPaymentId: 'pay_test_123' }),
      expect.any(Object),
    );
  });

  it.each([
    ['empty', ''],
    ['missing', undefined],
    ['wrong', 'deadbeef'],
    ['signed with another secret', checkoutSignature('order_test_123', 'pay_test_123', 'attacker-secret')],
    ['signed for another payment id', checkoutSignature('order_test_123', 'pay_other')],
  ])('rejects a %s signature without marking the payment paid', async (_label, signature) => {
    await expect(service.verifyPayment({
      orderId: 'order_test_123',
      paymentId: 'pay_test_123',
      signature,
      userId: OWNER,
    })).rejects.toMatchObject({ statusCode: 400, code: 'RAZORPAY_INVALID_SIGNATURE' });

    expect(repo.claimPendingAsSuccess).not.toHaveBeenCalled();
    expect(publisher.publishDomainEvent).not.toHaveBeenCalled();
    expect(repo.markPendingAsFailed).toHaveBeenCalledWith('order_test_123', 'Invalid payment signature');
  });

  it("does not let a user verify another user's order", async () => {
    await expect(service.verifyPayment({
      orderId: 'order_test_123',
      paymentId: 'pay_test_123',
      signature: checkoutSignature('order_test_123', 'pay_test_123'),
      userId: OTHER_USER,
    })).rejects.toMatchObject({ statusCode: 404 });

    expect(repo.claimPendingAsSuccess).not.toHaveBeenCalled();
    expect(repo.markPendingAsFailed).not.toHaveBeenCalled();
  });

  it('publishes nothing when the payment was already claimed concurrently (webhook won the race)', async () => {
    repo.claimPendingAsSuccess.mockResolvedValue(null);
    repo.findByRazorpayOrderId
      .mockResolvedValueOnce(pendingPayment)
      .mockResolvedValueOnce({ ...pendingPayment, status: PaymentStatus.SUCCESS });

    const result = await service.verifyPayment({
      orderId: 'order_test_123',
      paymentId: 'pay_test_123',
      signature: checkoutSignature('order_test_123', 'pay_test_123'),
      userId: OWNER,
    });

    expect(result.status).toBe(PaymentStatus.SUCCESS);
    expect(publisher.publishDomainEvent).not.toHaveBeenCalled();
  });

  it('refuses to create or verify payments in production with mock credentials', async () => {
    const prodService = new PaymentService(repo, publisher, MOCK_CONFIG, true);

    await expect(prodService.createOrder({ userId: OWNER, amount: 499 }))
      .rejects.toMatchObject({ statusCode: 503 });
    await expect(prodService.verifyPayment({
      orderId: 'order_test_123',
      paymentId: 'pay_test_123',
      signature: checkoutSignature('order_test_123', 'pay_test_123'),
      userId: OWNER,
    })).rejects.toMatchObject({ statusCode: 503 });
  });

  it('fails order creation instead of falling back to a simulated order when Razorpay errors (S14)', async () => {
    const liveService = new PaymentService(repo, publisher, { keyId: 'rzp_test_real', keySecret: 'real_secret', webhookSecret: 'whsec' }, false);
    liveService.razorpayClient = { orders: { create: jest.fn().mockRejectedValue(new Error('network down')) } };

    await expect(liveService.createOrder({ userId: OWNER, amount: 499 }))
      .rejects.toMatchObject({ statusCode: 502, code: 'RAZORPAY_ORDER_FAILED' });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('returns the existing order for a repeated idempotency key instead of creating a new one', async () => {
    repo.findByIdempotencyKey.mockResolvedValue(pendingPayment);

    const result = await service.createOrder({ userId: OWNER, amount: 499, idempotencyKey: 'idem-1' });

    expect(repo.findByIdempotencyKey).toHaveBeenCalledWith(OWNER, 'idem-1');
    expect(repo.create).not.toHaveBeenCalled();
    expect(result.orderId).toBe('order_test_123');
  });

  it("hides another user's payment from getPaymentById but allows admins", async () => {
    await expect(service.getPaymentById(pendingPayment._id, { userId: OTHER_USER, isAdmin: false }))
      .rejects.toMatchObject({ statusCode: 404 });
    await expect(service.getPaymentById(pendingPayment._id, { userId: OWNER, isAdmin: false }))
      .resolves.toBe(pendingPayment);
    await expect(service.getPaymentById(pendingPayment._id, { userId: OTHER_USER, isAdmin: true }))
      .resolves.toBe(pendingPayment);
  });

  describe('webhook', () => {
    const capturedEvent = {
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_wh_1', order_id: 'order_test_123' } } },
    };

    it('rejects a webhook with a bad signature', async () => {
      await expect(service.processWebhook(capturedEvent, 'bad-signature', JSON.stringify(capturedEvent)))
        .rejects.toMatchObject({ statusCode: 400, code: 'RAZORPAY_INVALID_SIGNATURE' });
      expect(repo.claimPendingAsSuccess).not.toHaveBeenCalled();
    });

    it('verifies against the raw body bytes, not a re-serialised object', async () => {
      // Razorpay's bytes need not match JSON.stringify output (spacing, key order)
      const rawBody = `{ "event": "payment.captured", "payload": { "payment": { "entity": { "id": "pay_wh_1", "order_id": "order_test_123" } } } }`;
      const signature = sign(MOCK_CONFIG.webhookSecret, rawBody);

      await service.processWebhook(JSON.parse(rawBody), signature, rawBody);

      expect(repo.claimPendingAsSuccess).toHaveBeenCalledWith('order_test_123', { razorpayPaymentId: 'pay_wh_1' });
      expect(publisher.publishDomainEvent).toHaveBeenCalledTimes(1);
    });

    it('does not publish twice when the payment was already settled', async () => {
      repo.claimPendingAsSuccess.mockResolvedValue(null);
      const rawBody = JSON.stringify(capturedEvent);

      await service.processWebhook(capturedEvent, sign(MOCK_CONFIG.webhookSecret, rawBody), rawBody);

      expect(publisher.publishDomainEvent).not.toHaveBeenCalled();
    });

    it('refuses webhooks in production when no real webhook secret is configured', async () => {
      const prodService = new PaymentService(repo, publisher, { keyId: 'rzp_live_x', keySecret: 'real', webhookSecret: 'mock_webhook_secret' }, true);
      const rawBody = JSON.stringify(capturedEvent);

      await expect(prodService.processWebhook(capturedEvent, sign('mock_webhook_secret', rawBody), rawBody))
        .rejects.toMatchObject({ statusCode: 503 });
    });
  });

  describe('HTTP layer (real payment-service app, mocked repository)', () => {
    let app;
    let appRepo;

    beforeEach(() => {
      const created = createPaymentApp(publisher);
      app = created.app;
      appRepo = { ...repo };
      created.paymentService.paymentRepository = appRepo;
    });

    it('rejects /verify without a signature at validation (422)', async () => {
      const res = await supertest(app)
        .post('/api/v1/payments/verify')
        .set('x-user-id', OWNER)
        .send({ orderId: 'order_test_123', paymentId: 'pay_test_123' });

      expect(res.status).toBe(422);
      expect(appRepo.claimPendingAsSuccess).not.toHaveBeenCalled();
    });

    it('accepts a webhook signed over the exact raw request body', async () => {
      const rawBody = `{"event":"payment.captured",  "payload":{"payment":{"entity":{"id":"pay_wh_2","order_id":"order_test_123"}}}}`;
      const res = await supertest(app)
        .post('/api/v1/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', sign(MOCK_CONFIG.webhookSecret, rawBody))
        .send(rawBody);

      expect(res.status).toBe(200);
      expect(appRepo.claimPendingAsSuccess).toHaveBeenCalledWith('order_test_123', { razorpayPaymentId: 'pay_wh_2' });
    });

    it('rejects an unsigned webhook (previously accepted when no secret was configured)', async () => {
      const res = await supertest(app)
        .post('/api/v1/payments/webhook')
        .send({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_x', order_id: 'order_test_123' } } } });

      expect(res.status).toBe(400);
      expect(appRepo.claimPendingAsSuccess).not.toHaveBeenCalled();
    });
  });
});

describe('S5: wallet top-up verification (wallet-service)', () => {
  let walletRepo;
  let txnRepo;
  let publisher;
  let service;
  let pendingTopup;

  beforeEach(() => {
    pendingTopup = {
      _id: '65fc8e129182a1048b111888',
      userId: OWNER,
      amount: 500,
      category: WalletTransactionCategory.TOPUP,
      status: WalletTransactionStatus.PENDING,
      razorpayOrderId: 'order_topup_1',
    };
    const wallet = { _id: '65fc8e129182a1048b111001', userId: OWNER, balance: 100, points: 0, cashbackBalance: 0 };
    walletRepo = {
      getOrCreateForUser: jest.fn().mockResolvedValue(wallet),
      findByUserId: jest.fn().mockResolvedValue(wallet),
      incrementBalance: jest.fn().mockImplementation(async (_userId, amount) => ({ ...wallet, balance: wallet.balance + amount })),
    };
    txnRepo = {
      create: jest.fn(),
      findByRazorpayOrderId: jest.fn().mockResolvedValue(pendingTopup),
      claimPendingTopup: jest.fn().mockImplementation(async () => ({ ...pendingTopup, status: WalletTransactionStatus.COMPLETED })),
      markPendingTopupFailed: jest.fn().mockResolvedValue(null),
      setBalanceAfter: jest.fn().mockResolvedValue({}),
    };
    publisher = { publishDomainEvent: jest.fn().mockResolvedValue(true) };
    service = new WalletService(walletRepo, txnRepo, {}, publisher, MOCK_CONFIG, false);
  });

  it('credits the wallet exactly once for a validly signed top-up', async () => {
    const result = await service.verifyTopupPayment(OWNER, {
      orderId: 'order_topup_1',
      paymentId: 'pay_topup_1',
      signature: checkoutSignature('order_topup_1', 'pay_topup_1'),
    });

    expect(txnRepo.claimPendingTopup).toHaveBeenCalledWith('order_topup_1', { userId: OWNER, razorpayPaymentId: 'pay_topup_1' });
    expect(walletRepo.incrementBalance).toHaveBeenCalledTimes(1);
    expect(walletRepo.incrementBalance).toHaveBeenCalledWith(OWNER, 500);
    expect(result.balance).toBe(600);
  });

  it.each([
    ['empty', ''],
    ['missing', undefined],
    ['forged', checkoutSignature('order_topup_1', 'pay_topup_1', 'attacker-secret')],
  ])('does not credit the wallet for a %s signature', async (_label, signature) => {
    await expect(service.verifyTopupPayment(OWNER, { orderId: 'order_topup_1', paymentId: 'pay_topup_1', signature }))
      .rejects.toMatchObject({ statusCode: 400, code: 'RAZORPAY_INVALID_SIGNATURE' });

    expect(walletRepo.incrementBalance).not.toHaveBeenCalled();
    expect(txnRepo.claimPendingTopup).not.toHaveBeenCalled();
  });

  it("does not let another user redeem someone else's top-up into their own wallet", async () => {
    await expect(service.verifyTopupPayment(OTHER_USER, {
      orderId: 'order_topup_1',
      paymentId: 'pay_topup_1',
      signature: checkoutSignature('order_topup_1', 'pay_topup_1'),
    })).rejects.toMatchObject({ statusCode: 404 });

    expect(walletRepo.incrementBalance).not.toHaveBeenCalled();
  });

  it('does not double-credit when the top-up was already claimed (concurrent verify / webhook)', async () => {
    txnRepo.claimPendingTopup.mockResolvedValue(null);

    await service.verifyTopupPayment(OWNER, {
      orderId: 'order_topup_1',
      paymentId: 'pay_topup_1',
      signature: checkoutSignature('order_topup_1', 'pay_topup_1'),
    });

    expect(walletRepo.incrementBalance).not.toHaveBeenCalled();
  });

  it('credits via a validly signed webhook, and a replayed webhook credits nothing', async () => {
    const rawBody = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_topup_wh', order_id: 'order_topup_1' } } },
    });
    const signature = sign(MOCK_CONFIG.webhookSecret, rawBody);

    await service.handleRazorpayWebhook(JSON.parse(rawBody), signature, rawBody);
    txnRepo.claimPendingTopup.mockResolvedValue(null);
    await service.handleRazorpayWebhook(JSON.parse(rawBody), signature, rawBody);

    expect(walletRepo.incrementBalance).toHaveBeenCalledTimes(1);
  });

  it('rejects an unsigned top-up webhook', async () => {
    const payload = { event: 'payment.captured', payload: { payment: { entity: { id: 'p', order_id: 'order_topup_1' } } } };
    await expect(service.handleRazorpayWebhook(payload, undefined, JSON.stringify(payload)))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(walletRepo.incrementBalance).not.toHaveBeenCalled();
  });

  it('refuses top-ups in production with mock credentials', async () => {
    const prodService = new WalletService(walletRepo, txnRepo, {}, publisher, MOCK_CONFIG, true);
    await expect(prodService.createTopupOrder(OWNER, 500)).rejects.toMatchObject({ statusCode: 503 });
  });
});
