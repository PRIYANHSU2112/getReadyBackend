import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { logger } from '@getready/logger';
import { DeviceTokenModel } from '../models/device-token.model.js';

const SERVICE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SERVICE_DIR, '../../../../');

// FCM error codes that mean the token is dead and should be dropped.
const STALE_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

/**
 * Firebase Cloud Messaging sender. Credentials are read from the JSON file at
 * FIREBASE_SERVICE_ACCOUNT_PATH (gitignored) — never from code or env values.
 * Without it, push is a logged no-op and in-app notifications keep working.
 */
export class PushService {
  constructor({ serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH, tokenModel = DeviceTokenModel } = {}) {
    this.serviceAccountPath = serviceAccountPath;
    this.tokenModel = tokenModel;
    this.messaging = null;
    this.initPromise = null;
  }

  async #init() {
    if (this.messaging) return this.messaging;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const projectId = process.env.FIREBASE_PROJECT_ID;
        const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
        const privateKey = process.env.FIREBASE_PRIVATE_KEY
          ? process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
          : null;

        let credentials = null;
        if (this.serviceAccountPath) {
          try {
            const fromCwd = path.resolve(process.cwd(), this.serviceAccountPath);
            const fromRoot = path.resolve(REPO_ROOT, this.serviceAccountPath);
            const resolved = fs.existsSync(fromCwd) ? fromCwd : fromRoot;
            credentials = JSON.parse(fs.readFileSync(resolved, 'utf8'));
          } catch (err) {
            logger.error({ err: err.message, path: this.serviceAccountPath }, 'Failed to read FIREBASE_SERVICE_ACCOUNT_PATH');
          }
        } else if (projectId && clientEmail && privateKey) {
          credentials = { project_id: projectId, client_email: clientEmail, private_key: privateKey };
        }

        if (!credentials) {
          logger.warn('Firebase credentials not configured — push notifications disabled');
          return null;
        }

        try {
          const { default: admin } = await import('firebase-admin');
          const app = admin.apps.length
            ? admin.app()
            : admin.initializeApp({ credential: admin.credential.cert(credentials) });
          this.messaging = admin.messaging(app);
          logger.info({ projectId: credentials.project_id }, 'Firebase push initialised');
          return this.messaging;
        } catch (err) {
          // Never log the credentials themselves.
          logger.error({ err: err.message }, 'Firebase push initialisation failed — push disabled');
          return null;
        }
      })();
    }
    return this.initPromise;
  }

  async registerToken({ userId, token, platform = 'android', app = 'customer' }) {
    return this.tokenModel.findOneAndUpdate(
      { token },
      { $set: { userId: String(userId), platform, app, lastSeenAt: new Date() } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  }

  async unregisterToken({ userId, token }) {
    const filter = token ? { token, userId: String(userId) } : { userId: String(userId) };
    return this.tokenModel.deleteMany(filter);
  }

  /**
   * Sends to every device of a user. `data` values must be strings (FCM requirement).
   * Booking requests use a data-only high-priority message so the app can ring + show
   * a full-screen alert even when backgrounded or killed.
   */
  async sendToUser(userId, { title, body, data = {}, channelId = 'general_alerts', dataOnly = false, app } = {}) {
    if (!userId) return { sent: 0 };
    const messaging = await this.#init();
    if (!messaging) return { sent: 0, disabled: true };

    const filter = { userId: String(userId), ...(app ? { app } : {}) };
    const tokens = (await this.tokenModel.find(filter).select('token').lean()).map((t) => t.token);
    if (!tokens.length) return { sent: 0 };

    const stringData = Object.fromEntries(
      Object.entries({ ...data, title: title || '', body: body || '', channelId }).map(([k, v]) => [k, v == null ? '' : String(v)]),
    );
    const message = {
      tokens,
      data: stringData,
      android: {
        priority: 'high',
        ttl: 60 * 1000,
        ...(dataOnly ? {} : { notification: { channelId, sound: channelId === 'booking_requests' ? 'booking_ring' : 'default' } }),
      },
      apns: {
        headers: { 'apns-priority': '10' },
        payload: { aps: { sound: 'default', 'content-available': 1 } },
      },
      ...(dataOnly ? {} : { notification: { title, body } }),
    };

    try {
      const res = await messaging.sendEachForMulticast(message);
      const stale = res.responses
        .map((r, i) => (!r.success && STALE_TOKEN_CODES.has(r.error?.code) ? tokens[i] : null))
        .filter(Boolean);
      if (stale.length) await this.tokenModel.deleteMany({ token: { $in: stale } });
      return { sent: res.successCount, failed: res.failureCount };
    } catch (err) {
      logger.error({ err: err.message, userId }, 'FCM send failed');
      return { sent: 0, error: err.message };
    }
  }

  /**
   * Dispatches a broadcast push notification to all registered devices matching `audience`
   * ('ALL_USERS', 'ALL_CUSTOMERS', 'VIP_MEMBERS', 'BEAUTICIANS').
   * Returns real token counts and FCM delivery stats.
   */
  async sendToAudience(audience, { title, body, data = {}, channelId = 'general_alerts' } = {}) {
    const appFilter =
      audience === 'BEAUTICIANS'
        ? { app: 'beautician' }
        : audience === 'ALL_USERS'
          ? { app: { $in: ['customer', 'beautician'] } }
          : { app: 'customer' };

    const docs = await this.tokenModel.find(appFilter).select('token').lean();
    const tokens = Array.from(new Set(docs.map((d) => d.token).filter(Boolean)));
    if (!tokens.length) {
      return { recipientCount: 0, sent: 0, failed: 0 };
    }

    const messaging = await this.#init();
    if (!messaging) {
      return { recipientCount: tokens.length, sent: 0, failed: 0, disabled: true };
    }

    const stringData = Object.fromEntries(
      Object.entries({ ...data, title: title || '', body: body || '', audience: audience || '', channelId }).map(
        ([k, v]) => [k, v == null ? '' : String(v)],
      ),
    );

    let sent = 0;
    let failed = 0;
    const stale = [];
    const CHUNK_SIZE = 500;

    for (let i = 0; i < tokens.length; i += CHUNK_SIZE) {
      const chunk = tokens.slice(i, i + CHUNK_SIZE);
      try {
        const res = await messaging.sendEachForMulticast({
          tokens: chunk,
          data: stringData,
          notification: { title, body },
          android: {
            priority: 'high',
            notification: { channelId, sound: 'default' },
          },
          apns: {
            headers: { 'apns-priority': '10' },
            payload: { aps: { sound: 'default', 'content-available': 1 } },
          },
        });
        sent += res.successCount;
        failed += res.failureCount;
        res.responses.forEach((r, idx) => {
          if (!r.success && STALE_TOKEN_CODES.has(r.error?.code)) {
            stale.push(chunk[idx]);
          }
        });
      } catch (err) {
        failed += chunk.length;
        logger.error({ err: err.message, audience }, 'FCM audience broadcast chunk failed');
      }
    }

    if (stale.length) {
      await this.tokenModel.deleteMany({ token: { $in: stale } });
    }

    return { recipientCount: tokens.length, sent, failed };
  }
}

export const pushService = new PushService();
export default pushService;
