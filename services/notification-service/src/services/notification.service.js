import { notificationsSentTotal, notificationsFailedTotal } from '@getready/metrics';
import { logger } from '@getready/logger';

const INTERNAL_SECRET = process.env.INTERNAL_API_SECRET || 'getready-internal-socket-secret';

function resolveGatewayUrl() {
  return (
    process.env.API_GATEWAY_URL ||
    (process.env.NODE_ENV === 'production' ? 'http://api-gateway:3000' : 'http://127.0.0.1:3000')
  );
}

function emitSocketToUser(userId, event, data) {
  if (!userId) return;
  const gatewayUrl = resolveGatewayUrl();
  fetch(`${gatewayUrl}/internal/socket/emit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-internal-secret': INTERNAL_SECRET,
    },
    body: JSON.stringify({ rooms: [`user:${String(userId)}`], event, data }),
    signal: AbortSignal.timeout(3000),
  }).catch((err) => {
    logger.debug({ err: err.message, event, userId }, 'Socket emit skipped or failed');
  });
}

export class NotificationService {
  constructor(notificationRepository, pushService = null) {
    this.notificationRepository = notificationRepository;
    this.pushService = pushService;
  }

  /**
   * Stores the in-app notification and, when `push` is given, also delivers it via FCM.
   * `push`: { channelId, dataOnly, app } — push failures never fail the in-app write.
   */
  async sendNotification({ userId, title, body, channel = 'IN_APP', data = {}, push = null }) {
    try {
      const notification = await this.notificationRepository.create({
        userId,
        title,
        body,
        channel,
        data,
        deliveryStatus: push ? 'PENDING' : 'SENT',
        lastAttemptAt: new Date(),
      });

      const notifId = notification?._id?.toString();

      // Real-time Socket.IO delivery so foregrounded apps update immediately.
      emitSocketToUser(userId, 'notification:new', {
        id: notifId,
        title,
        body,
        data: { ...data, notificationId: notifId },
        createdAt: notification?.createdAt || new Date().toISOString(),
      });

      if (push && this.pushService) {
        this.pushService
          .sendToUser(userId, { title, body, data: { ...data, notificationId: notifId }, ...push })
          .then((res) => {
            if (!this.notificationRepository.updateDeliveryStatus) return;
            if (res?.error) {
              return this.notificationRepository.updateDeliveryStatus(notifId, {
                deliveryStatus: 'FAILED',
                deliveryError: res.error,
              });
            }
            return this.notificationRepository.updateDeliveryStatus(notifId, {
              deliveryStatus: res?.disabled ? 'PENDING' : 'SENT',
              deliveryError: null,
            });
          })
          .catch((err) => {
            logger.warn({ err: err.message, userId }, 'Push delivery failed');
            if (this.notificationRepository.updateDeliveryStatus) {
              this.notificationRepository
                .updateDeliveryStatus(notifId, {
                  deliveryStatus: 'FAILED',
                  deliveryError: err.message,
                })
                .catch(() => undefined);
            }
          });
      }

      notificationsSentTotal.inc({ service: 'notification-service', channel });
      logger.info({ userId, title, channel }, 'Notification dispatched successfully');
      return notification;
    } catch (err) {
      notificationsFailedTotal.inc({ service: 'notification-service', channel });
      logger.error({ err, userId, title }, 'Failed to send notification');
      throw err;
    }
  }

  async listForUser(userId, options) {
    return this.notificationRepository.findByUserId(userId, options);
  }

  async markAsRead(id, userId) {
    return this.notificationRepository.markAsRead(id, userId);
  }

  async markAllAsRead(userId, role = '') {
    return this.notificationRepository.markAllAsRead(userId, role);
  }

  async delete(id, userId) {
    return this.notificationRepository.delete(id, userId);
  }

  async listAdmin(options) {
    return this.notificationRepository.findAdminWithPagination(options);
  }

  async getAdminStats() {
    return this.notificationRepository.getAdminStats();
  }

  async broadcast({ title, body = '', channel = 'PUSH', audience = 'ALL_CUSTOMERS', data = {} }) {
    const normalizedChannel = String(channel || 'PUSH').toUpperCase();
    const normalizedAudience = String(audience || 'ALL_CUSTOMERS').toUpperCase();

    let pushResult = { recipientCount: 0, sent: 0, failed: 0 };
    if (this.pushService && typeof this.pushService.sendToAudience === 'function') {
      try {
        pushResult = await this.pushService.sendToAudience(normalizedAudience, {
          title,
          body,
          data: { ...data, type: data?.type || 'BROADCAST', audience: normalizedAudience },
        });
      } catch (err) {
        logger.warn({ err: err.message, normalizedAudience }, 'Broadcast push dispatch failed');
      }
    }

    const recipientCount = pushResult.recipientCount || 0;
    const deliveredCount =
      normalizedChannel === 'PUSH'
        ? pushResult.sent || 0
        : recipientCount;

    const notification = await this.notificationRepository.create({
      userId: null,
      title,
      body,
      channel: normalizedChannel,
      audience: normalizedAudience,
      data: { ...data, type: data?.type || 'BROADCAST' },
      recipientCount,
      deliveredCount,
      read: false,
    });

    try {
      notificationsSentTotal.inc({ service: 'notification-service', channel: normalizedChannel });
    } catch {
      // metric inc optional
    }
    logger.info(
      { title, channel: normalizedChannel, audience: normalizedAudience, recipientCount, deliveredCount },
      'Broadcast campaign successfully dispatched',
    );
    return notification;
  }

  async updateAdminNotification(id, updates) {
    return this.notificationRepository.updateById(id, updates);
  }

  async deleteAdminNotification(id) {
    return this.notificationRepository.deleteById(id);
  }

  async retryNotification(id) {
    const existing = await this.notificationRepository.findById(id);
    if (!existing) return null;

    await this.notificationRepository.updateDeliveryStatus(id, {
      deliveryStatus: 'RETRYING',
      deliveryError: null,
      incrementRetry: true,
    });

    if (existing.userId && this.pushService) {
      try {
        const res = await this.pushService.sendToUser(String(existing.userId), {
          title: existing.title,
          body: existing.body,
          data: { ...(existing.data || {}), notificationId: String(existing._id) },
        });
        const failed = Boolean(res?.error);
        await this.notificationRepository.updateDeliveryStatus(id, {
          deliveryStatus: failed ? 'FAILED' : 'SENT',
          deliveryError: res?.error || null,
        });
      } catch (err) {
        await this.notificationRepository.updateDeliveryStatus(id, {
          deliveryStatus: 'FAILED',
          deliveryError: err.message,
        });
      }
      emitSocketToUser(existing.userId, 'notification:new', {
        id: String(existing._id),
        title: existing.title,
        body: existing.body,
        data: existing.data || {},
        createdAt: existing.createdAt,
      });
    } else if (!existing.userId && this.pushService) {
      const res = await this.pushService.sendToAudience(existing.audience || 'ALL_USERS', {
        title: existing.title,
        body: existing.body,
        data: existing.data || {},
      });
      await this.notificationRepository.updateDeliveryStatus(id, {
        deliveryStatus: res?.failed > 0 && res?.sent === 0 ? 'FAILED' : 'SENT',
        deliveryError: null,
      });
    }

    return this.notificationRepository.findById(id);
  }
}

