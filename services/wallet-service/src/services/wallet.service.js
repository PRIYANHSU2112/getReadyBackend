import mongoose from 'mongoose';
import Razorpay from 'razorpay';
import { AppError, NotFoundError, ValidationError, ConflictError, HttpStatus, ErrorCodes } from '@getready/errors';
import {
  hasRealRazorpayKeys,
  hasRealWebhookSecret,
  isValidPaymentSignature,
  isValidWebhookSignature,
} from './razorpay.signature.js';
import {
  WalletTransactionType,
  WalletTransactionCategory,
  WalletTransactionStatus,
} from '../models/wallet.enum.js';
import {
  toWalletDto,
  toWalletTransactionDto,
  toLoyaltyRuleDto,
} from './wallet.mapper.js';
import { config } from '../config/index.js';
import { walletCreditsTotal, walletDebitsTotal } from '@getready/metrics';
import { logger } from '@getready/logger';

const RAZORPAY_ORDER_TIMEOUT_MS = parseInt(process.env.RAZORPAY_ORDER_TIMEOUT_MS || '10000', 10);
// Tags checkout's wallet debit/refund so they're never confused with other booking credits.
const BOOKING_WALLET_SOURCE = 'BOOKING_CHECKOUT';
// The online-paid part of a cancelled booking, refunded into the wallet at the customer's choice.
const BOOKING_ONLINE_REFUND_SOURCE = 'BOOKING_CANCEL_TO_WALLET';

export class WalletService {
  constructor(
    walletRepository,
    transactionRepository,
    loyaltyRuleRepository,
    publisher = null,
    razorpayConfig = config.razorpay,
    isProduction = config.isProduction,
  ) {
    this.walletRepository = walletRepository;
    this.transactionRepository = transactionRepository;
    this.loyaltyRuleRepository = loyaltyRuleRepository;
    this.publisher = publisher;
    this.razorpayConfig = razorpayConfig;
    this.isProduction = Boolean(isProduction);

    this.razorpayClient = hasRealRazorpayKeys(razorpayConfig)
      ? new Razorpay({ key_id: razorpayConfig.keyId, key_secret: razorpayConfig.keySecret })
      : null;
  }

  async getLoyaltyRules() {
    const rule = await this.loyaltyRuleRepository.findRule();
    return toLoyaltyRuleDto(rule);
  }

  async updateLoyaltyRules(payload, adminUserId = null) {
    const rule = await this.loyaltyRuleRepository.updateRule(payload, adminUserId);
    return toLoyaltyRuleDto(rule);
  }

  async getWallet(userId) {
    const wallet = await this.walletRepository.getOrCreateForUser(userId);
    return toWalletDto(wallet);
  }

  // Production must never run on the local mock credentials.
  #assertGatewayConfigured() {
    if (this.isProduction && !hasRealRazorpayKeys(this.razorpayConfig)) {
      throw new AppError('Payment gateway is not configured', HttpStatus.SERVICE_UNAVAILABLE, ErrorCodes.SERVICE_UNAVAILABLE);
    }
  }

  async createTopupOrder(userId, amount) {
    if (amount <= 0) throw new ValidationError('Amount must be positive');
    this.#assertGatewayConfigured();

    const wallet = await this.walletRepository.getOrCreateForUser(userId);
    const amountInPaise = Math.round(amount * 100);

    // Simulated order ids exist only for local/test runs without Razorpay keys;
    // verification still requires a valid HMAC signature either way.
    let orderId = `order_sim_${Date.now()}`;
    if (this.razorpayClient) {
      let timer;
      try {
        const rzpPromise = this.razorpayClient.orders.create({
          amount: amountInPaise,
          currency: 'INR',
          receipt: `wallet_${wallet._id}_${Date.now()}`.slice(0, 40),
          notes: { userId: String(userId), type: 'WALLET_TOPUP' },
        });
        const rzpTimeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Razorpay timeout')), RAZORPAY_ORDER_TIMEOUT_MS);
        });
        const rzpOrder = await Promise.race([rzpPromise, rzpTimeout]);
        orderId = rzpOrder.id;
      } catch (err) {
        logger.error({ err: err.message, userId }, 'Razorpay topup order creation failed');
        throw new AppError('Could not create payment order. Please try again.', HttpStatus.BAD_GATEWAY, ErrorCodes.RAZORPAY_ORDER_FAILED);
      } finally {
        clearTimeout(timer);
      }
    }

    await this.transactionRepository.create({
      walletId: wallet._id,
      userId,
      type: WalletTransactionType.CREDIT,
      category: WalletTransactionCategory.TOPUP,
      amount,
      balanceAfter: wallet.balance,
      status: WalletTransactionStatus.PENDING,
      razorpayOrderId: orderId,
      description: 'Wallet topup order initiated',
    });

    return {
      orderId,
      amount,
      currency: 'INR',
      keyId: this.razorpayConfig.keyId,
    };
  }

  async verifyTopupPayment(userId, { orderId, paymentId, signature }) {
    this.#assertGatewayConfigured();

    const txn = await this.transactionRepository.findByRazorpayOrderId(orderId);
    // Another user's top-up is reported as not found so order ids cannot be probed or redeemed.
    if (!txn || String(txn.userId) !== String(userId) || txn.category !== WalletTransactionCategory.TOPUP) {
      throw new NotFoundError('Topup transaction not found');
    }

    if (txn.status === WalletTransactionStatus.COMPLETED) {
      const wallet = await this.walletRepository.findByUserId(userId);
      return toWalletDto(wallet);
    }
    if (txn.status !== WalletTransactionStatus.PENDING) {
      throw new AppError(`Topup is ${String(txn.status).toLowerCase()} and cannot be verified`, HttpStatus.CONFLICT, ErrorCodes.PAYMENT_FAILED);
    }

    // The signature is always required; there is no unsigned verification path.
    const valid = isValidPaymentSignature({
      orderId,
      paymentId,
      signature,
      keySecret: this.razorpayConfig.keySecret,
    });
    if (!valid) {
      await this.transactionRepository.markPendingTopupFailed(orderId, 'Invalid payment signature');
      throw new AppError('Invalid payment signature', HttpStatus.BAD_REQUEST, ErrorCodes.RAZORPAY_INVALID_SIGNATURE);
    }

    const claimed = await this.transactionRepository.claimPendingTopup(orderId, { userId, razorpayPaymentId: paymentId });
    if (!claimed) {
      // Already credited concurrently (e.g. by the webhook): return the current wallet.
      const wallet = await this.walletRepository.findByUserId(userId);
      return toWalletDto(wallet);
    }

    const wallet = await this.#creditClaimedTopup(claimed);
    return toWalletDto(wallet);
  }

  async #creditClaimedTopup(txn) {
    const wallet = await this.walletRepository.incrementBalance(txn.userId, txn.amount);
    if (!wallet) {
      throw new AppError('Wallet not found for topup', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    }
    await this.transactionRepository.setBalanceAfter(txn._id, wallet.balance);

    walletCreditsTotal.inc({ service: 'wallet-service', category: 'TOPUP' });

    if (this.publisher) {
      await this.publisher.publishDomainEvent('WalletCredited', {
        userId: txn.userId,
        amount: txn.amount,
        balance: wallet.balance,
        category: 'TOPUP',
      }, { aggregateId: String(wallet._id) });
    }
    return wallet;
  }

  async creditWallet(userId, amount, category = WalletTransactionCategory.ADMIN_ADJUSTMENT, referenceId = null, description = '', metadata = {}) {
    if (amount <= 0) throw new ValidationError('Credit amount must be greater than zero');

    const wallet = await this.walletRepository.getOrCreateForUser(userId);
    wallet.balance += amount;
    await this.walletRepository.save(wallet);

    const txn = await this.transactionRepository.create({
      walletId: wallet._id,
      userId,
      type: WalletTransactionType.CREDIT,
      category,
      amount,
      balanceAfter: wallet.balance,
      status: WalletTransactionStatus.COMPLETED,
      referenceId,
      description,
      metadata,
    });

    walletCreditsTotal.inc({ service: 'wallet-service', category });

    if (this.publisher) {
      await this.publisher.publishDomainEvent('WalletCredited', {
        userId,
        amount,
        balance: wallet.balance,
        category,
        referenceId,
      }, { aggregateId: String(wallet._id) });
    }

    return { wallet: toWalletDto(wallet), transaction: toWalletTransactionDto(txn) };
  }

  async debitWallet(userId, amount, category = WalletTransactionCategory.BOOKING_PAYMENT, referenceId = null, description = '', metadata = {}) {
    if (amount <= 0) throw new ValidationError('Debit amount must be greater than zero');

    const wallet = await this.walletRepository.getOrCreateForUser(userId);
    if (wallet.balance < amount) {
      throw new ValidationError('Insufficient wallet balance');
    }

    wallet.balance -= amount;
    await this.walletRepository.save(wallet);

    const txn = await this.transactionRepository.create({
      walletId: wallet._id,
      userId,
      type: WalletTransactionType.DEBIT,
      category,
      amount,
      balanceAfter: wallet.balance,
      status: WalletTransactionStatus.COMPLETED,
      referenceId,
      description,
      metadata,
    });

    walletDebitsTotal.inc({ service: 'wallet-service', category });

    if (this.publisher) {
      await this.publisher.publishDomainEvent('WalletDebited', {
        userId,
        amount,
        balance: wallet.balance,
        category,
        referenceId,
      }, { aggregateId: String(wallet._id) });
    }

    return { wallet: toWalletDto(wallet), transaction: toWalletTransactionDto(txn) };
  }

  /**
   * Checkout pays part of a booking from the wallet. Idempotent per booking: a retried
   * checkout gets the first debit back instead of being charged again.
   */
  async debitForBooking(userId, amount, bookingId, bookingNumber = null) {
    const existing = await this.transactionRepository.findBookingTransaction(
      bookingId, WalletTransactionType.DEBIT, WalletTransactionCategory.BOOKING_PAYMENT, BOOKING_WALLET_SOURCE,
    );
    if (existing) return toWalletTransactionDto(existing);
    if (!(amount > 0)) throw new ValidationError('Debit amount must be greater than zero');

    await this.walletRepository.getOrCreateForUser(userId);
    const wallet = await this.walletRepository.decrementBalanceIfSufficient(userId, amount);
    if (!wallet) throw new ValidationError('Insufficient wallet balance');

    let txn;
    try {
      txn = await this.transactionRepository.create({
        walletId: wallet._id,
        userId,
        type: WalletTransactionType.DEBIT,
        category: WalletTransactionCategory.BOOKING_PAYMENT,
        amount,
        balanceAfter: wallet.balance,
        status: WalletTransactionStatus.COMPLETED,
        referenceId: String(bookingId),
        description: `Wallet payment for booking #${bookingNumber || bookingId}`,
        metadata: { source: BOOKING_WALLET_SOURCE },
      });
    } catch (err) {
      // Never keep money without a ledger row.
      await this.walletRepository.incrementBalance(userId, amount);
      throw err;
    }
    walletDebitsTotal.inc({ service: 'wallet-service', category: WalletTransactionCategory.BOOKING_PAYMENT });
    return toWalletTransactionDto(txn);
  }

  /**
   * Gives back what a booking took from the wallet (cancelled, or its online part never paid).
   * Idempotent per booking; `amount` caps the refund (e.g. after a cancellation fee).
   */
  async refundForBooking(bookingId, amount = null) {
    const debit = await this.transactionRepository.findBookingTransaction(
      bookingId, WalletTransactionType.DEBIT, WalletTransactionCategory.BOOKING_PAYMENT, BOOKING_WALLET_SOURCE,
    );
    if (!debit) return null;
    const refunded = await this.transactionRepository.findBookingTransaction(
      bookingId, WalletTransactionType.CREDIT, WalletTransactionCategory.BOOKING_REFUND, BOOKING_WALLET_SOURCE,
    );
    if (refunded) return toWalletTransactionDto(refunded);

    const refundAmount = amount == null ? debit.amount : Math.min(Math.max(0, Number(amount)), debit.amount);
    if (refundAmount <= 0) return null;

    const wallet = await this.walletRepository.incrementBalance(debit.userId, refundAmount);
    const txn = await this.transactionRepository.create({
      walletId: wallet._id,
      userId: debit.userId,
      type: WalletTransactionType.CREDIT,
      category: WalletTransactionCategory.BOOKING_REFUND,
      amount: refundAmount,
      balanceAfter: wallet.balance,
      status: WalletTransactionStatus.COMPLETED,
      referenceId: String(bookingId),
      description: 'Wallet refund for cancelled booking',
      metadata: { source: BOOKING_WALLET_SOURCE },
    });
    walletCreditsTotal.inc({ service: 'wallet-service', category: WalletTransactionCategory.BOOKING_REFUND });
    return toWalletTransactionDto(txn);
  }

  /**
   * A cancelled booking's online-paid part, refunded into the Glow Wallet because the customer
   * chose "Glow Wallet (instant)". Idempotent per booking via its own ledger source, so it never
   * collides with refundForBooking (which returns the wallet-paid part).
   */
  async creditCancelledBookingToWallet(userId, bookingId, amount, bookingNumber = null) {
    const existing = await this.transactionRepository.findBookingTransaction(
      bookingId, WalletTransactionType.CREDIT, WalletTransactionCategory.BOOKING_REFUND, BOOKING_ONLINE_REFUND_SOURCE,
    );
    if (existing) return toWalletTransactionDto(existing);
    if (!(amount > 0)) return null;
    const { transaction } = await this.creditWallet(
      userId,
      amount,
      WalletTransactionCategory.BOOKING_REFUND,
      String(bookingId),
      `Refund for cancelled booking #${bookingNumber || bookingId}`,
      { source: BOOKING_ONLINE_REFUND_SOURCE },
    );
    return transaction;
  }

  /** Pays one referral reward exactly once (keyed by `referenceId`); the credit sends the push notification. */
  async creditReferralBonus(userId, amount, referenceId, description) {
    const existing = await this.transactionRepository.findBookingTransaction(
      referenceId, WalletTransactionType.CREDIT, WalletTransactionCategory.REFERRAL_BONUS,
    );
    if (existing) return toWalletTransactionDto(existing);
    if (!(amount > 0)) return null;
    const { transaction } = await this.creditWallet(
      userId, amount, WalletTransactionCategory.REFERRAL_BONUS, referenceId, description,
    );
    return transaction;
  }

  async addPoints(userId, points, reason = 'Loyalty points added', referenceId = null) {
    if (points <= 0) throw new ValidationError('Points must be positive');

    const wallet = await this.walletRepository.getOrCreateForUser(userId);
    wallet.points += points;
    wallet.totalPointsEarned += points;
    await this.walletRepository.save(wallet);

    await this.transactionRepository.create({
      walletId: wallet._id,
      userId,
      type: WalletTransactionType.CREDIT,
      category: WalletTransactionCategory.LOYALTY_POINTS_EARNED,
      amount: 0,
      points,
      balanceAfter: wallet.balance,
      pointsBalanceAfter: wallet.points,
      status: WalletTransactionStatus.COMPLETED,
      referenceId,
      description: reason,
    });

    return toWalletDto(wallet);
  }

  async deductPoints(userId, points, reason = 'Loyalty points redeemed', referenceId = null) {
    if (points <= 0) throw new ValidationError('Points must be positive');

    const wallet = await this.walletRepository.getOrCreateForUser(userId);
    if (wallet.points < points) {
      throw new ValidationError('Insufficient points balance');
    }

    wallet.points -= points;
    await this.walletRepository.save(wallet);

    await this.transactionRepository.create({
      walletId: wallet._id,
      userId,
      type: WalletTransactionType.DEBIT,
      category: WalletTransactionCategory.LOYALTY_POINTS_REDEEMED,
      amount: 0,
      points,
      balanceAfter: wallet.balance,
      pointsBalanceAfter: wallet.points,
      status: WalletTransactionStatus.COMPLETED,
      referenceId,
      description: reason,
    });

    return toWalletDto(wallet);
  }

  async listTransactions(userId, options) {
    const { transactions, total } = await this.transactionRepository.listByUser(userId, options);
    return {
      transactions: transactions.map(toWalletTransactionDto),
      total,
    };
  }

  async handleRazorpayWebhook(payload, signature, rawBody = null) {
    const { webhookSecret } = this.razorpayConfig;
    if (this.isProduction && !hasRealWebhookSecret(webhookSecret)) {
      throw new AppError('Payment webhook is not configured', HttpStatus.SERVICE_UNAVAILABLE, ErrorCodes.SERVICE_UNAVAILABLE);
    }
    if (!isValidWebhookSignature({ rawBody, payload, signature, webhookSecret })) {
      throw new AppError('Invalid webhook signature', HttpStatus.BAD_REQUEST, ErrorCodes.RAZORPAY_INVALID_SIGNATURE);
    }

    const payment = payload?.payload?.payment?.entity;
    const orderId = payment?.order_id;
    if (!orderId) return { received: true };

    if (payload.event === 'payment.captured') {
      const claimed = await this.transactionRepository.claimPendingTopup(orderId, { razorpayPaymentId: payment.id });
      if (claimed) {
        await this.#creditClaimedTopup(claimed);
      }
    } else if (payload.event === 'payment.failed') {
      await this.transactionRepository.markPendingTopupFailed(orderId, payment.error_description || 'Topup payment failed');
    }

    return { received: true };
  }

  async listWallets(queryParams = {}) {
    const {
      page = 1,
      limit = 25,
      search,
      status,
      walletType,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = queryParams;

    const filter = {};

    if (walletType && walletType !== 'ALL') {
      filter.walletType = String(walletType).toUpperCase();
    }

    if (status && status !== 'all' && status !== 'ALL') {
      filter.status = status.toUpperCase();
    }

    if (search && search.trim()) {
      const regex = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ walletNumber: regex }];
    }

    const parsedLimit = Math.min(Math.max(1, parseInt(limit, 10) || 25), 100);
    const parsedPage = Math.max(1, parseInt(page, 10) || 1);

    return this.walletRepository.findWithPagination({
      filter,
      page: parsedPage,
      limit: parsedLimit,
      sortBy,
      sortOrder,
    });
  }

  async getKpis() {
    return this.walletRepository.getKpis();
  }

  async createWalletManual(data) {
    const userId = data.userId || new mongoose.Types.ObjectId();
    const wallet = await this.walletRepository.getOrCreateForUser(userId);
    if (data.balance) wallet.balance = Number(data.balance);
    if (data.status) wallet.status = data.status;
    await this.walletRepository.save(wallet);
    return toWalletDto(wallet);
  }

  async updateWallet(id, data) {
    const wallet = await this.walletRepository.update(id, data);
    if (!wallet) throw new NotFoundError('Wallet not found');
    return toWalletDto(wallet);
  }

  async deleteWallet(id) {
    const wallet = await this.walletRepository.update(id, { status: 'INACTIVE', isActive: false });
    if (!wallet) throw new NotFoundError('Wallet not found');
    return { id, deleted: true };
  }
}
