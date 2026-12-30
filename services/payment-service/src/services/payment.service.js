import Razorpay from 'razorpay';
import { AppError, NotFoundError, ValidationError, HttpStatus, ErrorCodes } from '@getready/errors';
import { PaymentStatus, PaymentMethod } from '../models/payment.model.js';
import { config } from '../config/index.js';
import { paymentsSuccessTotal, paymentsFailedTotal } from '@getready/metrics';
import { logger } from '@getready/logger';
import {
  hasRealRazorpayKeys,
  hasRealWebhookSecret,
  isValidPaymentSignature,
  isValidWebhookSignature,
} from './razorpay.signature.js';

const RAZORPAY_ORDER_TIMEOUT_MS = parseInt(process.env.RAZORPAY_ORDER_TIMEOUT_MS || '10000', 10);

export class PaymentService {
  constructor(paymentRepository, publisher = null, razorpayConfig = config.razorpay, isProduction = config.isProduction, bookingClient = null, membershipClient = null) {
    this.paymentRepository = paymentRepository;
    // When set, a booking payment is always charged the booking's own payable amount (S7).
    this.bookingClient = bookingClient;
    this.membershipClient = membershipClient;
    this.publisher = publisher;
    this.razorpayConfig = razorpayConfig;
    this.isProduction = Boolean(isProduction);

    this.razorpayClient = hasRealRazorpayKeys(razorpayConfig)
      ? new Razorpay({ key_id: razorpayConfig.keyId, key_secret: razorpayConfig.keySecret })
      : null;
  }

  // Production must never run on the local mock credentials.
  #assertGatewayConfigured() {
    if (this.isProduction && !hasRealRazorpayKeys(this.razorpayConfig)) {
      throw new AppError('Payment gateway is not configured', HttpStatus.SERVICE_UNAVAILABLE, ErrorCodes.SERVICE_UNAVAILABLE);
    }
  }

  async createOrder({ userId, bookingId = null, subscriptionId = null, amount, currency = 'INR', idempotencyKey = null, metadata = {} }) {
    // A subscription link is set only here, from a server-verified amount; never trusted from the client.
    const { subscriptionId: _ignored, ...safeMetadata } = metadata || {};
    metadata = safeMetadata;
    if (bookingId && this.bookingClient) {
      const charge = this.bookingClient.getBookingCharge
        ? await this.bookingClient.getBookingCharge(bookingId, userId)
        : { amount: await this.bookingClient.getPayableAmount(bookingId, userId), purpose: 'BOOKING' };
      amount = charge.amount;
      metadata = { ...metadata, purpose: charge.purpose };
    } else if (subscriptionId) {
      if (!this.membershipClient) throw new ValidationError('Membership payments are not available');
      amount = await this.membershipClient.getPayableAmount(subscriptionId, userId);
      metadata = { ...metadata, subscriptionId: String(subscriptionId) };
    }
    if (!(amount > 0)) throw new ValidationError('Payment amount must be positive');
    this.#assertGatewayConfigured();

    if (idempotencyKey) {
      const existing = await this.paymentRepository.findByIdempotencyKey(userId, idempotencyKey);
      if (existing) {
        return {
          paymentId: existing._id,
          orderId: existing.razorpayOrderId,
          amount: existing.amount,
          currency: existing.currency,
          keyId: this.razorpayConfig.keyId,
        };
      }
    }

    const amountInPaise = Math.round(amount * 100);
    // Simulated order ids exist only for local/test runs without Razorpay keys;
    // verification still requires a valid HMAC signature either way.
    let orderId = `order_sim_${Date.now()}`;

    if (this.razorpayClient) {
      let timer;
      try {
        const rzpPromise = this.razorpayClient.orders.create({
          amount: amountInPaise,
          currency,
          receipt: `rcpt_${bookingId || userId}_${Date.now()}`.slice(0, 40),
          notes: { userId: String(userId), bookingId: String(bookingId || '') },
        });
        const rzpTimeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Razorpay timeout')), RAZORPAY_ORDER_TIMEOUT_MS);
        });
        const rzpOrder = await Promise.race([rzpPromise, rzpTimeout]);
        orderId = rzpOrder.id;
      } catch (err) {
        logger.error({ err: err.message, userId, bookingId }, 'Razorpay payment order creation failed');
        throw new AppError('Could not create payment order. Please try again.', HttpStatus.BAD_GATEWAY, ErrorCodes.RAZORPAY_ORDER_FAILED);
      } finally {
        clearTimeout(timer);
      }
    }

    const finalIdempotencyKey = idempotencyKey || `idem_${userId}_${bookingId || Date.now()}_${Date.now()}`;

    const payment = await this.paymentRepository.create({
      userId,
      bookingId,
      amount,
      currency,
      status: PaymentStatus.PENDING,
      paymentMethod: PaymentMethod.RAZORPAY,
      razorpayOrderId: orderId,
      idempotencyKey: finalIdempotencyKey,
      metadata,
    });

    if (this.publisher) {
      await this.publisher.publishDomainEvent('PaymentInitiated', {
        paymentId: payment._id,
        userId,
        bookingId,
        amount,
        orderId,
      }, { aggregateId: String(payment._id) });
    }

    return {
      paymentId: payment._id,
      orderId,
      amount,
      currency,
      keyId: this.razorpayConfig.keyId,
    };
  }

  async #publishSucceeded(payment, razorpayPaymentId) {
    paymentsSuccessTotal.inc({ service: 'payment-service', method: payment.paymentMethod, gateway: 'RAZORPAY', currency: payment.currency || 'INR' });
    if (this.publisher) {
      await this.publisher.publishDomainEvent('PaymentSucceeded', {
        paymentId: payment._id,
        userId: payment.userId,
        bookingId: payment.bookingId,
        amount: payment.amount,
        // BOOKING (the visit itself) or ADD_ON (services added mid-visit); booking-service settles accordingly.
        purpose: payment.metadata?.purpose ?? null,
        razorpayPaymentId,
        razorpayOrderId: payment.razorpayOrderId,
      }, { aggregateId: String(payment._id) });
    }
    const subscriptionId = payment.metadata?.subscriptionId;
    if (subscriptionId && this.membershipClient) {
      // Paid already; a failed activation is logged for retry rather than failing the verify call.
      await this.membershipClient
        .activate({ subscriptionId, paymentId: razorpayPaymentId, paymentOrderId: payment.razorpayOrderId })
        .catch((err) => logger.error({ err: err.message, subscriptionId }, 'Membership activation after payment failed'));
    }
  }

  async verifyPayment({ orderId, paymentId, signature, userId }) {
    this.#assertGatewayConfigured();

    const payment = await this.paymentRepository.findByRazorpayOrderId(orderId);
    // Another user's order is reported as not found so order ids cannot be probed.
    if (!payment || String(payment.userId) !== String(userId)) {
      throw new NotFoundError('Payment order not found');
    }

    if (payment.status === PaymentStatus.SUCCESS) {
      return payment;
    }
    if (payment.status !== PaymentStatus.PENDING) {
      throw new AppError(`Payment is ${payment.status.toLowerCase()} and cannot be verified`, HttpStatus.CONFLICT, ErrorCodes.PAYMENT_FAILED);
    }

    // The signature is always required; there is no unsigned verification path.
    const valid = isValidPaymentSignature({
      orderId,
      paymentId,
      signature,
      keySecret: this.razorpayConfig.keySecret,
    });
    if (!valid) {
      await this.paymentRepository.markPendingAsFailed(orderId, 'Invalid payment signature');
      paymentsFailedTotal.inc({ service: 'payment-service', method: payment.paymentMethod, gateway: 'RAZORPAY', reason: 'SIGNATURE_MISMATCH' });
      throw new AppError('Invalid payment signature', HttpStatus.BAD_REQUEST, ErrorCodes.RAZORPAY_INVALID_SIGNATURE);
    }

    const claimed = await this.paymentRepository.claimPendingAsSuccess(orderId, {
      razorpayPaymentId: paymentId,
      razorpaySignature: signature,
    });
    if (!claimed) {
      // Already settled concurrently (e.g. by the webhook): return the current state.
      return this.paymentRepository.findByRazorpayOrderId(orderId);
    }

    await this.#publishSucceeded(claimed, paymentId);
    return claimed;
  }

  async processWebhook(payload, signature, rawBody = null) {
    const { webhookSecret } = this.razorpayConfig;
    if (this.isProduction && !hasRealWebhookSecret(webhookSecret)) {
      throw new AppError('Payment webhook is not configured', HttpStatus.SERVICE_UNAVAILABLE, ErrorCodes.SERVICE_UNAVAILABLE);
    }
    if (!isValidWebhookSignature({ rawBody, payload, signature, webhookSecret })) {
      throw new AppError('Invalid webhook signature', HttpStatus.BAD_REQUEST, ErrorCodes.RAZORPAY_INVALID_SIGNATURE);
    }

    const event = payload?.event;
    const paymentEntity = payload?.payload?.payment?.entity;
    const orderId = paymentEntity?.order_id;
    if (!orderId) return { received: true };

    if (event === 'payment.captured') {
      const claimed = await this.paymentRepository.claimPendingAsSuccess(orderId, { razorpayPaymentId: paymentEntity.id });
      if (claimed) {
        await this.#publishSucceeded(claimed, paymentEntity.id);
      }
    } else if (event === 'payment.failed') {
      const failed = await this.paymentRepository.markPendingAsFailed(orderId, paymentEntity.error_description || 'Payment failed');
      if (failed) {
        paymentsFailedTotal.inc({ service: 'payment-service', method: failed.paymentMethod, gateway: 'RAZORPAY', reason: failed.failureReason });
        if (this.publisher) {
          await this.publisher.publishDomainEvent('PaymentFailed', {
            paymentId: failed._id,
            userId: failed.userId,
            bookingId: failed.bookingId,
            amount: failed.amount,
            purpose: failed.metadata?.purpose ?? null,
            reason: failed.failureReason,
          }, { aggregateId: String(failed._id) });
        }
      }
    }

    return { received: true };
  }

  async refundPayment(paymentId, { amount, reason }) {
    const payment = await this.paymentRepository.findById(paymentId);
    if (!payment) throw new NotFoundError('Payment not found');

    if (payment.status !== PaymentStatus.SUCCESS) {
      throw new ValidationError('Only successful payments can be refunded');
    }

    const refundAmount = amount || payment.amount;
    if (refundAmount > payment.amount) {
      throw new ValidationError('Refund amount cannot exceed payment amount');
    }

    if (this.razorpayClient && payment.razorpayPaymentId) {
      await this.razorpayClient.payments.refund(payment.razorpayPaymentId, {
        amount: Math.round(refundAmount * 100),
        notes: { reason: reason || 'Customer refund' },
      });
    }

    payment.refundAmount += refundAmount;
    payment.status = payment.refundAmount >= payment.amount ? PaymentStatus.REFUNDED : PaymentStatus.PARTIALLY_REFUNDED;
    await this.paymentRepository.save(payment);

    if (this.publisher) {
      await this.publisher.publishDomainEvent('PaymentRefunded', {
        paymentId: payment._id,
        userId: payment.userId,
        bookingId: payment.bookingId,
        amount: refundAmount,
        reason,
      }, { aggregateId: String(payment._id) });
    }

    return payment;
  }

  /**
   * Service-to-service: returns a cancelled booking's online payment to its original source.
   * Only the booking's own payment (not mid-visit add-ons) is refunded, capped at `amount`.
   * Idempotent: what was already refunded is subtracted, so a replay refunds nothing twice.
   */
  async refundForBooking(bookingId, { amount, reason = 'Booking cancelled' } = {}) {
    const payments = (await this.paymentRepository.findByBookingId(bookingId)).filter(
      (p) =>
        (p.metadata?.purpose ?? 'BOOKING') !== 'ADD_ON' &&
        [PaymentStatus.SUCCESS, PaymentStatus.PARTIALLY_REFUNDED, PaymentStatus.REFUNDED].includes(p.status),
    );
    if (payments.length === 0) return { refunded: 0, payments: [] };

    const alreadyRefunded = payments.reduce((sum, p) => sum + (Number(p.refundAmount) || 0), 0);
    let remaining = Math.max(0, Number(amount) - alreadyRefunded);
    let refunded = 0;
    const touched = [];

    for (const payment of payments) {
      if (remaining <= 0) break;
      const refundable = Math.max(0, Number(payment.amount) - (Number(payment.refundAmount) || 0));
      const part = Math.min(refundable, remaining);
      if (part <= 0) continue;
      await this.refundPayment(payment._id, { amount: part, reason });
      remaining -= part;
      refunded += part;
      touched.push(String(payment._id));
    }
    return { refunded, payments: touched };
  }

  async getPaymentById(id, { userId = null, isAdmin = false } = {}) {
    const payment = await this.paymentRepository.findById(id);
    if (!payment || (!isAdmin && String(payment.userId) !== String(userId))) {
      throw new NotFoundError('Payment not found');
    }
    return payment;
  }

  async listPayments(queryParams = {}) {
    const {
      page = 1,
      limit = 25,
      search,
      status,
      method,
      paymentMethod,
      dateFrom,
      dateTo,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = queryParams;

    const filter = {};

    if (status && status !== 'all' && status !== 'ALL') {
      filter.status = status.toUpperCase();
    }

    const selectedMethod = method || paymentMethod;
    if (selectedMethod && selectedMethod !== 'all') {
      filter.paymentMethod = selectedMethod.toUpperCase();
    }

    if (search && search.trim()) {
      const regex = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [
        { paymentNumber: regex },
        { razorpayOrderId: regex },
        { razorpayPaymentId: regex },
      ];
    }

    if (dateFrom || dateTo) {
      filter.createdAt = {};
      if (dateFrom) filter.createdAt.$gte = new Date(dateFrom);
      if (dateTo) filter.createdAt.$lte = new Date(dateTo);
    }

    const parsedLimit = Math.min(Math.max(1, parseInt(limit, 10) || 25), 100);
    const parsedPage = Math.max(1, parseInt(page, 10) || 1);

    return this.paymentRepository.findWithPagination({
      filter,
      page: parsedPage,
      limit: parsedLimit,
      sortBy,
      sortOrder,
    });
  }

  async getKpis() {
    return this.paymentRepository.getKpis();
  }

  async createPaymentManual(data) {
    const amount = Number(data.amount || 0);
    if (amount <= 0) throw new ValidationError('Amount must be greater than 0');

    return this.paymentRepository.create({
      userId: data.userId || '650000000000000000000001',
      bookingId: data.bookingId || null,
      amount,
      currency: data.currency || 'INR',
      status: (data.status || 'SUCCESS').toUpperCase(),
      paymentMethod: (data.method || data.paymentMethod || 'RAZORPAY').toUpperCase(),
      metadata: data.metadata || {},
    });
  }

  async updatePayment(id, data) {
    const payment = await this.paymentRepository.update(id, data);
    if (!payment) throw new NotFoundError('Payment not found');
    return payment;
  }

  async deletePayment(id) {
    const payment = await this.paymentRepository.update(id, { status: PaymentStatus.FAILED });
    if (!payment) throw new NotFoundError('Payment not found');
    return { id, deleted: true };
  }
}
