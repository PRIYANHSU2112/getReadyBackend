import { AppError, HttpStatus } from '@getready/errors';
import { logger } from '@getready/logger';

export class SmsService {
  constructor(provider = 'console', msg91Config = {}, fetchImpl = globalThis.fetch) {
    this.provider = String(provider || 'console').toLowerCase();
    this.msg91 = msg91Config || {};
    this.fetch = fetchImpl;
  }

  #formatMobile(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    const countryCode = String(this.msg91.countryCode || '91').replace(/\D/g, '') || '91';
    const local10 = digits.length >= 10 ? digits.slice(-10) : digits;
    return `${countryCode}${local10}`;
  }

  async sendOtp(phone, otp, purpose, { appHash, role } = {}) {
    const roleDefaultHash =
      role === 'beautician' ? this.msg91.beauticianAppHash : this.msg91.customerAppHash;
    const resolvedHash = String(
      appHash || roleDefaultHash || this.msg91.appHash || process.env.OTP_APP_HASH || '',
    ).trim();
    if (this.provider !== 'msg91') {
      if (process.env.NODE_ENV !== 'production') {
        logger.info({ phone, otp, purpose, appHash: resolvedHash || undefined, provider: this.provider }, `[SMS OTP] Code ${otp} for ${purpose} sent to ${phone}`);
      } else {
        logger.info({ phone, purpose, provider: this.provider }, `[SMS OTP] Dispatched for ${purpose}`);
      }
      return { delivered: true, provider: this.provider };
    }

    const authKey = this.msg91.authKey;
    const flowId = this.msg91.flowId;
    if (!authKey || !flowId) {
      throw new AppError(
        'SMS service is not configured properly',
        HttpStatus.INTERNAL_SERVER_ERROR,
        'SMS_CONFIG_MISSING',
      );
    }

    const host = String(this.msg91.host || 'api.msg91.com').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const rawPath = String(this.msg91.flowPath || '/api/v5/flow/');
    const flowPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    const url = `https://${host}${flowPath}`;
    const mobiles = this.#formatMobile(phone);

    const payload = {
      template_id: flowId,
      ...(this.msg91.sender ? { sender: this.msg91.sender } : {}),
      short_url: '0',
      recipients: [
        {
          mobiles,
          otp: String(otp),
          var: String(otp),
          OTP: String(otp),
          ...(resolvedHash ? { appHash: resolvedHash, hash: resolvedHash, app_hash: resolvedHash } : {}),
        },
      ],
    };

    let res;
    let body = null;
    try {
      res = await this.fetch(url, {
        method: 'POST',
        headers: {
          authkey: authKey,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
      body = await res.json().catch(() => null);
    } catch (err) {
      logger.error({ err: err?.message, mobiles, purpose }, 'MSG91 Flow API request failed');
      throw new AppError(
        'Unable to send OTP SMS right now. Please try again.',
        HttpStatus.BAD_GATEWAY,
        'SMS_DELIVERY_FAILED',
      );
    }

    if (!res.ok || body?.type === 'error') {
      logger.error(
        { status: res.status, responseType: body?.type, message: body?.message, mobiles, purpose },
        'MSG91 Flow API returned error',
      );
      throw new AppError(
        body?.message || 'Failed to send OTP SMS. Please try again.',
        HttpStatus.BAD_GATEWAY,
        'SMS_DELIVERY_FAILED',
      );
    }

    logger.info({ mobiles, purpose, provider: 'msg91', requestId: body?.request_id || body?.message }, 'MSG91 OTP dispatched');
    return { delivered: true, provider: 'msg91', requestId: body?.request_id || body?.message || null };
  }

  async sendEmailOtp(email, otp, purpose) {
    logger.info({ email, otp, purpose, provider: this.provider }, `[EMAIL OTP] Code ${otp} for ${purpose} sent to ${email}`);
    return true;
  }
}
