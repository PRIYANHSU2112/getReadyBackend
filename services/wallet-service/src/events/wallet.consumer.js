import { logger } from '@getready/logger';
import { IdempotencyModel } from '../models/idempotency.model.js';
import { IdempotencyService } from '@getready/rabbitmq';
import { WalletTransactionCategory } from '../models/wallet.enum.js';
import { UserClient } from '../services/user-client.js';

export class WalletConsumer {
  constructor(eventConsumer, walletService, beauticianWalletService = null, userClient = new UserClient()) {
    this.consumer = eventConsumer;
    this.walletService = walletService;
    this.beauticianWalletService = beauticianWalletService;
    this.userClient = userClient;
    this.idempotency = new IdempotencyService(IdempotencyModel, 'wallet-service');
  }

  /**
   * Referral & Earn: the referred customer's first eligible completed booking pays both sides once.
   * user-service decides eligibility (atomic claim); each credit is idempotent by reference, so a
   * replayed event never pays twice.
   */
  async rewardReferral(data) {
    const refereeId = data.accountOwnerId || data.userId;
    if (!refereeId || !data.bookingId || !this.userClient) return;
    const claim = await this.userClient.claimReferralReward({
      refereeId,
      bookingId: data.bookingId,
      bookingValue: data.bookingValue ?? data.payableAmount ?? 0,
    });
    if (!claim?.eligible) return;
    await this.walletService.creditReferralBonus(
      claim.referrerId,
      claim.referrerAmount,
      `referral:${claim.refereeId}:referrer`,
      'Referral reward: your friend completed their first booking',
    );
    await this.walletService.creditReferralBonus(
      claim.refereeId,
      claim.refereeAmount,
      `referral:${claim.refereeId}:referee`,
      'Welcome reward for joining with a referral',
    );
    await this.userClient.markReferralRewardCredited(claim.refereeId);
  }

  async start() {
    await this.consumer.subscribe(
      'wallet-service.events',
      [
        'payment.succeeded',
        'payment.refunded',
        'booking.cancelled',
        'booking.created',
        'booking.completed',
      ],
      this.handleEvent.bind(this),
    );
    logger.info('WalletConsumer listening for payment & booking events');
  }

  async handleEvent(envelope) {
    const { eventType, eventId, data } = envelope;

    await this.idempotency.process(eventId, eventType, async () => {
      logger.info({ eventType, eventId, data }, 'Processing event in wallet-service');

      switch (eventType) {
        // BookingCreated: checkout debits the wallet directly (/internal/booking-debit) and
        // cancellations refund it the same way, so the event must not charge a second time.
        case 'BookingCompleted': {
          // 1. Customer Rewards & Cashback
          const ownerId = data.accountOwnerId || data.userId;
          if (ownerId && data.cashbackEarned > 0) {
            await this.walletService.creditWallet(
              ownerId,
              data.cashbackEarned,
              WalletTransactionCategory.CASHBACK,
              data.bookingId,
              `Cashback reward for completed booking #${data.bookingNumber || data.bookingId}`,
              { eventId },
            );
          }
          if (ownerId && data.pointsEarned > 0) {
            await this.walletService.addPoints(
              ownerId,
              data.pointsEarned,
              `Reward points for completed booking #${data.bookingNumber || data.bookingId}`,
              data.bookingId,
            );
          }

          // 2. Beautician Service Earnings Credit
          if (this.beauticianWalletService) {
            if (Array.isArray(data.beauticianPayouts) && data.beauticianPayouts.length > 0) {
              for (const bp of data.beauticianPayouts) {
                if (bp.beauticianId && bp.netPayoutAmount > 0) {
                  await this.beauticianWalletService.creditBookingEarnings(bp.beauticianId, {
                    bookingId: data.bookingId,
                    bookingNumber: data.bookingNumber,
                    grossAmount: bp.grossAmount || 0,
                    commissionAmount: bp.commissionAmount || 0,
                    netPayoutAmount: bp.netPayoutAmount,
                    customerName: data.customerName || 'Customer',
                    serviceNames: bp.serviceNames || data.serviceNames || 'Salon Service',
                  });
                }
              }
            } else if (data.beauticianId && (data.beauticianPayout > 0 || data.payableAmount > 0)) {
              const netPayout = data.beauticianPayout || Math.round((data.payableAmount || 0) * 0.8);
              await this.beauticianWalletService.creditBookingEarnings(data.beauticianId, {
                bookingId: data.bookingId,
                bookingNumber: data.bookingNumber,
                grossAmount: data.grossAmount || data.payableAmount || 0,
                commissionAmount: data.commissionAmount || Math.round((data.payableAmount || 0) * 0.2),
                netPayoutAmount: netPayout,
                customerName: data.customerName || 'Customer',
                serviceNames: data.serviceNames || 'Salon Service',
              });
            }
          }

          // 3. Referral & Earn. Isolated: a failure here must not re-run (and double-pay) the steps above.
          await this.rewardReferral(data).catch((err) =>
            logger.error({ err, bookingId: data.bookingId }, 'Referral reward failed; safe to replay for this booking'),
          );
          break;
        }
        case 'PaymentRefunded': {
          if (data.userId && data.amount) {
            await this.walletService.creditWallet(
              data.userId,
              data.amount,
              WalletTransactionCategory.BOOKING_REFUND,
              data.bookingId || data.paymentId,
              'Refund for booking/payment',
              { eventId },
            );
          }
          break;
        }
        case 'BookingCancelled': {
          if (data.refundToWallet && data.userId && data.refundAmount > 0) {
            await this.walletService.creditWallet(
              data.userId,
              data.refundAmount,
              WalletTransactionCategory.BOOKING_REFUND,
              data.bookingId,
              `Refund for cancelled booking #${data.bookingId}`,
              { eventId },
            );
          }
          break;
        }
        default:
          break;
      }
    });
  }
}
