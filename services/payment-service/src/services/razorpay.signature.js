import crypto from 'crypto';

export const MOCK_KEY_ID = 'rzp_test_mock_key';
export const MOCK_KEY_SECRET = 'mock_secret';
export const MOCK_WEBHOOK_SECRET = 'mock_webhook_secret';

/**
 * True when real Razorpay API credentials are configured (not the local mock defaults).
 */
export function hasRealRazorpayKeys({ keyId, keySecret } = {}) {
  return Boolean(keyId && keySecret && keyId !== MOCK_KEY_ID && keySecret !== MOCK_KEY_SECRET);
}

export function hasRealWebhookSecret(webhookSecret) {
  return Boolean(webhookSecret && webhookSecret !== MOCK_WEBHOOK_SECRET);
}

export function computeHmacSha256(secret, payload) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * Constant-time comparison of two hex signatures.
 */
export function signaturesMatch(expected, provided) {
  if (typeof expected !== 'string' || typeof provided !== 'string' || !provided) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Checkout signature: HMAC_SHA256(order_id + "|" + payment_id, key_secret).
 */
export function isValidPaymentSignature({ orderId, paymentId, signature, keySecret }) {
  if (!orderId || !paymentId || !keySecret) return false;
  return signaturesMatch(computeHmacSha256(keySecret, `${orderId}|${paymentId}`), signature);
}

/**
 * Webhook signature: HMAC_SHA256(raw request body, webhook_secret).
 * Razorpay signs the exact bytes it sent, so the raw body must be used when available.
 */
export function isValidWebhookSignature({ rawBody, payload, signature, webhookSecret }) {
  if (!webhookSecret) return false;
  const body = rawBody != null ? rawBody : JSON.stringify(payload ?? {});
  return signaturesMatch(computeHmacSha256(webhookSecret, body), signature);
}
