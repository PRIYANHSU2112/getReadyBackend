import { logger } from '@getready/logger';
import { config } from '../config/index.js';

const INTERNAL_SECRET = process.env.INTERNAL_API_SECRET || 'getready-internal-socket-secret';

function resolveGatewayUrl() {
  return (
    process.env.API_GATEWAY_URL ||
    config.services?.gateway ||
    (config.isProduction ? 'http://api-gateway:3000' : 'http://127.0.0.1:3000')
  );
}

function resolveNotificationUrl() {
  return (
    process.env.NOTIFICATION_SERVICE_URL ||
    config.services?.notification ||
    (config.isProduction ? 'http://notification-service:3009' : 'http://127.0.0.1:3009')
  );
}

/**
 * Fire-and-forget Socket.IO broadcast via API Gateway's internal emit endpoint.
 */
export function emitSocketEvent(rooms, event, data) {
  const gatewayUrl = resolveGatewayUrl();
  const roomList = Array.isArray(rooms) ? rooms.filter(Boolean) : [rooms].filter(Boolean);
  if (!roomList.length) return;

  fetch(`${gatewayUrl}/internal/socket/emit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-internal-secret': INTERNAL_SECRET,
    },
    body: JSON.stringify({ rooms: roomList, event, data }),
    signal: AbortSignal.timeout(3000),
  }).catch((err) => {
    logger.debug({ err: err.message, event }, 'Socket emit skipped or failed');
  });
}

/**
 * Fire-and-forget in-app + push notification via notification-service.
 */
export function dispatchSupportNotification({ userId, title, body, data = {}, push = null }) {
  if (!userId) return;
  const notificationUrl = resolveNotificationUrl();

  fetch(`${notificationUrl}/api/v1/notifications/send`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-user-id': String(userId),
      'x-user-role': 'admin',
    },
    body: JSON.stringify({
      userId: String(userId),
      title,
      body,
      channel: 'IN_APP',
      data,
      ...(push ? { push } : {}),
    }),
    signal: AbortSignal.timeout(4000),
  })
    .then(() => {
      emitSocketEvent(`user:${userId}`, 'notification:new', {
        title,
        body,
        data,
        createdAt: new Date().toISOString(),
      });
    })
    .catch((err) => {
      logger.warn({ err: err.message, userId }, 'Support notification dispatch failed');
    });
}
