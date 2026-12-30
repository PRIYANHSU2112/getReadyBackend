import { logger } from '@getready/logger';
import { IdempotencyModel } from '../models/idempotency.model.js';
import { IdempotencyService } from '@getready/rabbitmq';

export class NotificationConsumer {
  constructor(eventConsumer, notificationService) {
    this.consumer = eventConsumer;
    this.notificationService = notificationService;
    this.idempotency = new IdempotencyService(IdempotencyModel, 'notification-service');
  }

  async start() {
    await this.consumer.subscribe(
      'notification.events.queue',
      ['booking.#', 'beautician.#', 'payment.#', 'wallet.#', 'user.#'],
      this.handleEvent.bind(this),
    );
    logger.info('NotificationConsumer subscribed to domain events');
  }

  async handleEvent(envelope) {
    const { eventType, eventId, data = {} } = envelope;

    await this.idempotency.runIdempotent(eventId, eventType, async () => {
      logger.info({ eventType, eventId, data }, 'Processing notification for event');
      const customerId = data.userId || data.accountOwnerId;
      const bookingRef = data.bookingNumber || data.bookingId;

      switch (eventType) {
        case 'UserRegistered': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Welcome to GetReady!',
              body: `Hello ${data.name || 'there'}, your account is ready. Explore our beauty and salon services!`,
              data: { eventId, type: 'WELCOME' },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          break;
        }
        case 'BookingCreated': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Booking Placed',
              body: `Your booking #${bookingRef} has been created. Total: ₹${data.payableAmount || data.totalAmount || 0}`,
              data: { eventId, type: 'booking_created', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          break;
        }
        case 'BookingConfirmed': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Booking Confirmed!',
              body: `Your booking #${bookingRef} is confirmed${data.bookingDate ? ` for ${data.bookingDate}` : ''}.`,
              data: { eventId, type: 'booking_confirmed', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          const confirmedBeauticians = [
            ...(Array.isArray(data.assignments) ? data.assignments.map((a) => a?.beauticianId) : []),
            ...(Array.isArray(data.beauticianIds) ? data.beauticianIds : []),
            ...(data.beauticianId ? [data.beauticianId] : []),
          ].filter(Boolean).map(String);
          for (const beauticianId of new Set(confirmedBeauticians)) {
            await this.notificationService.sendNotification({
              userId: beauticianId,
              title: 'Booking Confirmed',
              body: `Booking #${bookingRef} is confirmed${data.bookingDate ? ` for ${data.bookingDate}` : ''}.`,
              data: { eventId, type: 'booking_confirmed', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          break;
        }
        case 'BookingCancelled': {
          const reasonSuffix = data.reason ? ` Reason: ${data.reason}` : '';
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Booking Cancelled',
              body: `Booking #${bookingRef} has been cancelled.${reasonSuffix}`,
              data: { eventId, type: 'booking_cancelled', bookingId: data.bookingId, bookingNumber: bookingRef, reason: data.reason || '' },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          const cancelBeauticians = [
            ...(Array.isArray(data.assignments) ? data.assignments.map((a) => a?.beauticianId) : []),
            ...(Array.isArray(data.beauticianIds) ? data.beauticianIds : []),
            ...(data.beauticianId ? [data.beauticianId] : []),
          ].filter(Boolean).map(String);
          for (const beauticianId of new Set(cancelBeauticians)) {
            await this.notificationService.sendNotification({
              userId: beauticianId,
              title: 'Booking Cancelled',
              body: `Booking #${bookingRef} was cancelled.${reasonSuffix}`,
              data: { eventId, type: 'cancellation', bookingId: data.bookingId, bookingNumber: bookingRef, reason: data.reason || '' },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          break;
        }
        case 'BookingExpired':
        case 'booking.expired': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Booking Expired',
              body: `Booking #${bookingRef} expired as no beautician accepted in time.`,
              data: { eventId, type: 'booking_expired', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          const expiredBeauticians = [
            ...(Array.isArray(data.assignments) ? data.assignments.map((a) => a?.beauticianId) : []),
            ...(Array.isArray(data.beauticianIds) ? data.beauticianIds : []),
            ...(data.beauticianId ? [data.beauticianId] : []),
          ].filter(Boolean).map(String);
          for (const beauticianId of new Set(expiredBeauticians)) {
            await this.notificationService.sendNotification({
              userId: beauticianId,
              title: 'Booking Expired',
              body: `Booking request #${bookingRef} has expired.`,
              data: { eventId, type: 'booking_expired', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          break;
        }
        case 'BookingStarted': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Service Started',
              body: `Your service for booking #${bookingRef} has started.`,
              data: { eventId, type: 'booking_started', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          const startedBeauticians = [
            ...(Array.isArray(data.assignments) ? data.assignments.map((a) => a?.beauticianId) : []),
            ...(Array.isArray(data.beauticianIds) ? data.beauticianIds : []),
            ...(data.beauticianId ? [data.beauticianId] : []),
          ].filter(Boolean).map(String);
          for (const beauticianId of new Set(startedBeauticians)) {
            await this.notificationService.sendNotification({
              userId: beauticianId,
              title: 'Service Started',
              body: `Service started for booking #${bookingRef}.`,
              data: { eventId, type: 'booking_started', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          break;
        }
        case 'BookingServiceCompleted': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: data.allCompleted ? 'All Services Completed' : 'Service Item Completed',
              body: data.allCompleted
                ? `All services for booking #${bookingRef} are complete. Share the End OTP with your beautician to finish.`
                : `${data.serviceName || 'A service'} for booking #${bookingRef} has been completed.`,
              data: { eventId, type: 'booking_service_completed', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          if (data.beauticianId) {
            await this.notificationService.sendNotification({
              userId: String(data.beauticianId),
              title: data.allCompleted ? 'All Services Completed' : 'Service Item Completed',
              body: data.allCompleted
                ? `All services for booking #${bookingRef} are marked complete. Ask customer for End OTP.`
                : `${data.serviceName || 'Service'} for booking #${bookingRef} marked complete.`,
              data: { eventId, type: 'booking_service_completed', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          break;
        }
        case 'BookingCompleted': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Booking Completed!',
              body: `Your booking #${bookingRef} is complete. Thank you for choosing GetReady!`,
              data: { eventId, type: 'booking_completed', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          const payoutBeauticians = Array.isArray(data.beauticianPayouts)
            ? data.beauticianPayouts.filter((p) => p?.beauticianId)
            : [];
          const notifiedBeauticians = new Set();
          for (const p of payoutBeauticians) {
            const bId = String(p.beauticianId);
            notifiedBeauticians.add(bId);
            await this.notificationService.sendNotification({
              userId: bId,
              title: 'Booking Completed',
              body: `Booking #${bookingRef} is completed${p.amount ? `. ₹${p.amount} added to your wallet.` : '.'}`,
              data: { eventId, type: 'booking_completed', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          const fallbackBeauticians = [
            ...(Array.isArray(data.assignments) ? data.assignments.map((a) => a?.beauticianId) : []),
            ...(Array.isArray(data.beauticianIds) ? data.beauticianIds : []),
            ...(data.beauticianId ? [data.beauticianId] : []),
          ].filter(Boolean).map(String);
          for (const bId of new Set(fallbackBeauticians)) {
            if (notifiedBeauticians.has(bId)) continue;
            await this.notificationService.sendNotification({
              userId: bId,
              title: 'Booking Completed',
              body: `Booking #${bookingRef} has been completed.`,
              data: { eventId, type: 'booking_completed', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          break;
        }
        case 'BookingRescheduled':
        case 'booking.rescheduled': {
          const scheduleNote =
            data.newDate && data.newStartTime ? ` to ${data.newDate} at ${data.newStartTime}` : '';
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Booking Rescheduled',
              body: `Your booking #${bookingRef} has been rescheduled${scheduleNote}.`,
              data: { eventId, type: 'booking_rescheduled', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          if (data.beauticianId) {
            await this.notificationService.sendNotification({
              userId: String(data.beauticianId),
              title: 'Booking Rescheduled',
              body: `Booking #${bookingRef} has been rescheduled${scheduleNote}.`,
              data: { eventId, type: 'booking_rescheduled', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          break;
        }
        case 'BeauticianAssignmentRejected': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Reassigning Beautician',
              body: `We are assigning another beautician for your booking #${bookingRef}.`,
              data: { eventId, type: 'booking_rejected', bookingId: data.bookingId, bookingNumber: bookingRef, reason: data.reason || '' },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          if (data.beauticianId) {
            await this.notificationService.sendNotification({
              userId: String(data.beauticianId),
              title: 'Booking Declined',
              body: `You declined booking #${bookingRef}.`,
              data: { eventId, type: 'booking_rejected', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          break;
        }
        case 'BeauticianAssignmentAccepted': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Beautician Accepted!',
              body: `A beautician has accepted your booking #${bookingRef}.`,
              data: { eventId, type: 'booking_accepted', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          if (data.beauticianId) {
            await this.notificationService.sendNotification({
              userId: String(data.beauticianId),
              title: 'Booking Accepted',
              body: `You have accepted booking #${bookingRef}.`,
              data: { eventId, type: 'booking_accepted', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          break;
        }
        case 'BeauticianEnRoute': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Beautician On The Way',
              body: `Your beautician is on the way for booking #${bookingRef}.`,
              data: { eventId, type: 'beautician_arriving', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          if (data.beauticianId) {
            await this.notificationService.sendNotification({
              userId: String(data.beauticianId),
              title: 'On The Way',
              body: `Customer notified that you are on the way for booking #${bookingRef}.`,
              data: { eventId, type: 'beautician_arriving', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          break;
        }
        case 'BeauticianReached': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Beautician Has Arrived',
              body: `Your beautician has reached your location for booking #${bookingRef}.`,
              data: { eventId, type: 'beautician_arrived', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          if (data.beauticianId) {
            await this.notificationService.sendNotification({
              userId: String(data.beauticianId),
              title: 'Arrived at Location',
              body: `Customer notified of your arrival for booking #${bookingRef}. Ask for Start OTP to begin.`,
              data: { eventId, type: 'beautician_arrived', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'beautician' },
            });
          }
          break;
        }
        case 'BookingOtpResent': {
          // The OTP itself goes only to the customer who owns the booking.
          if (customerId) {
            const isStart = String(data.otpType || 'START').toUpperCase() === 'START';
            await this.notificationService.sendNotification({
              userId: customerId,
              title: isStart ? 'Your service start OTP' : 'Your service completion OTP',
              body: `OTP ${data.otp} for booking #${bookingRef}. Share it with your professional. It expires in 15 minutes.`,
              data: { eventId, type: 'booking', bookingId: data.bookingId, otpType: data.otpType },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          break;
        }
        case 'PaymentSucceeded': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Payment Successful',
              body: `Payment of ₹${data.amount} received successfully.`,
              data: { eventId, type: 'booking', paymentId: data.paymentId, bookingId: data.bookingId },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          break;
        }
        case 'PaymentFailed': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Payment Failed',
              body: `Payment${data.amount ? ` of ₹${data.amount}` : ''} could not be completed. Please try again.`,
              data: { eventId, type: 'booking', paymentId: data.paymentId, bookingId: data.bookingId },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          break;
        }
        case 'PaymentRefunded': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Refund Initiated',
              body: `Refund${data.amount ? ` of ₹${data.amount}` : ''} has been initiated for your booking.`,
              data: { eventId, type: 'booking', paymentId: data.paymentId, bookingId: data.bookingId },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          break;
        }
        case 'WalletCredited': {
          if (customerId) {
            const isReferral = data.category === 'REFERRAL_BONUS';
            await this.notificationService.sendNotification({
              userId: customerId,
              title: isReferral ? 'Referral reward 🎉' : 'Wallet Credited',
              body: isReferral
                ? `₹${data.amount} referral reward added to your Glow Wallet. Current balance: ₹${data.balance}`
                : `₹${data.amount} has been credited to your wallet. Current balance: ₹${data.balance}`,
              data: { eventId, ...(isReferral ? { type: 'REFERRAL_REWARD' } : {}) },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          break;
        }
        case 'WalletDebited': {
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Wallet Debited',
              body: `₹${data.amount} has been debited from your wallet. Current balance: ₹${data.balance}`,
              data: { eventId },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          break;
        }
        case 'BeauticianAssigned': {
          // New job request → ring the beautician's phone (data-only, high priority, full-screen).
          const recipients = (data.assignments || [])
            .filter((a) => a?.beauticianId && String(a.assignmentStatus || 'ASSIGNED').toUpperCase() === 'ASSIGNED')
            .map((a) => String(a.beauticianId));
          for (const beauticianId of new Set(recipients)) {
            await this.notificationService.sendNotification({
              userId: beauticianId,
              title: 'New booking request',
              body: `Booking #${bookingRef} has been assigned to you. Tap to accept.`,
              data: { eventId, type: 'BOOKING_REQUEST', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'booking_requests', dataOnly: true, app: 'beautician' },
            });
          }
          if (customerId) {
            await this.notificationService.sendNotification({
              userId: customerId,
              title: 'Beautician Assigned',
              body: `A beautician has been assigned to your booking #${bookingRef}.`,
              data: { eventId, type: 'booking_assigned', bookingId: data.bookingId, bookingNumber: bookingRef },
              push: { channelId: 'default', app: 'customer' },
            });
          }
          break;
        }
        default:
          break;
      }
    });
  }
}
