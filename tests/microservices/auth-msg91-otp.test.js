import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../../services/auth-service/src/app.js';
import { AuthService } from '../../services/auth-service/src/services/auth.service.js';
import { SmsService } from '../../services/auth-service/src/services/sms.service.js';
import { OtpRepository } from '../../services/auth-service/src/repositories/otp.repository.js';
import { JwtService } from '../../services/auth-service/src/services/jwt.service.js';

function makeConfig(overrides = {}) {
  return {
    port: 3001,
    jwt: {
      secret: 'test_jwt_secret_key_at_least_32_characters_long',
      expiresIn: '1d',
      refreshSecret: 'test_refresh_secret_key_at_least_32_chars_long',
      refreshExpiresIn: '7d',
    },
    otp: {
      ttlSeconds: 300,
      length: 6,
      maxAttempts: 5,
      resendCooldownSeconds: 30,
      maxResendsPerHour: 3,
      ...(overrides.otp || {}),
    },
    smsProvider: overrides.smsProvider || 'msg91',
    msg91: {
      authKey: 'test_msg91_auth_key',
      host: 'api.msg91.com',
      flowPath: '/api/v5/flow/',
      flowId: '63614b3dabf10640e61fa856',
      sender: 'Home Service',
      countryCode: '91',
    },
    dummyOtp: {
      enabled: true,
      phone: '8305804161',
      code: '123456',
      ...(overrides.dummyOtp || {}),
    },
    metricsEnabled: false,
  };
}

describe('MSG91 DLT OTP & Admin/Mobile Auth Integration', () => {
  it('SmsService dispatches MSG91 Flow v5 API with DLT template payload', async () => {
    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push({ url, init: { ...init, body: JSON.parse(init.body) } });
      return {
        ok: true,
        status: 200,
        json: async () => ({ type: 'success', message: 'req_12345' }),
      };
    };

    const sms = new SmsService('msg91', {
      authKey: 'test_auth_key',
      host: 'api.msg91.com',
      flowPath: '/api/v5/flow/',
      flowId: '63614b3dabf10640e61fa856',
      sender: 'Home Service',
      countryCode: '91',
    }, mockFetch);

    const res = await sms.sendOtp('+91 9876543210', '482910', 'login');
    assert.equal(res.delivered, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.msg91.com/api/v5/flow/');
    assert.equal(calls[0].init.headers.authkey, 'test_auth_key');
    assert.equal(calls[0].init.body.template_id, '63614b3dabf10640e61fa856');
    assert.equal(calls[0].init.body.sender, 'Home Service');
    assert.equal(calls[0].init.body.recipients[0].mobiles, '919876543210');
    assert.equal(calls[0].init.body.recipients[0].otp, '482910');
  });

  it('Generates random 6-digit OTP for normal numbers via MSG91 and rejects invalid OTP', async () => {
    const sent = [];
    const cfg = makeConfig();
    const otpRepo = new OtpRepository(cfg);
    const smsService = {
      sendOtp: async (phone, otp, purpose) => {
        sent.push({ phone, otp, purpose });
        return { delivered: true };
      },
      sendEmailOtp: async () => true,
    };
    const userClient = {
      findOrCreateMobileUser: async ({ phone, role }) => ({ id: 'u1', phone, role, isActive: true }),
    };
    const jwtService = new JwtService(cfg.jwt.secret, cfg.jwt.expiresIn, cfg.jwt.refreshSecret, cfg.jwt.refreshExpiresIn);
    const authService = new AuthService(otpRepo, null, userClient, jwtService, smsService, cfg);

    await authService.mobileSendOtp({ phone: '9876543210', role: 'customer' });
    assert.equal(sent.length, 1);
    assert.match(sent[0].otp, /^\d{6}$/);

    // Invalid OTP rejected
    await assert.rejects(
      () => authService.mobileVerifyOtp({ phone: '9876543210', otp: '000000', role: 'customer' }),
      (err) => err.code === 'OTP_INVALID',
    );

    // Resend cooldown enforced
    await assert.rejects(
      () => authService.mobileResendOtp({ phone: '9876543210', role: 'customer' }),
      (err) => err.code === 'OTP_RATE_LIMITED',
    );

    // Valid OTP succeeds and issues JWT tokens
    const loginRes = await authService.mobileVerifyOtp({ phone: '9876543210', otp: sent[0].otp, role: 'customer' });
    assert.ok(loginRes.accessToken);
    assert.ok(loginRes.refreshToken);
    assert.equal(loginRes.user.role, 'customer');

    // Reusing OTP after verification fails with OTP_EXPIRED
    await assert.rejects(
      () => authService.mobileVerifyOtp({ phone: '9876543210', otp: sent[0].otp, role: 'customer' }),
      (err) => err.code === 'OTP_EXPIRED',
    );
  });

  it('Uses dummy OTP 123456 ONLY for 8305804161 in non-production without calling MSG91', async () => {
    const sent = [];
    const cfg = makeConfig();
    const otpRepo = new OtpRepository(cfg);
    const smsService = {
      sendOtp: async (phone, otp) => {
        sent.push({ phone, otp });
        return { delivered: true };
      },
      sendEmailOtp: async () => true,
    };
    const userClient = {
      findOrCreateMobileUser: async ({ phone, role }) => ({ id: 'u2', phone, role, isActive: true }),
    };
    const jwtService = new JwtService(cfg.jwt.secret, cfg.jwt.expiresIn, cfg.jwt.refreshSecret, cfg.jwt.refreshExpiresIn);
    const authService = new AuthService(otpRepo, null, userClient, jwtService, smsService, cfg);

    await authService.mobileSendOtp({ phone: '+918305804161', role: 'beautician' });
    assert.equal(sent.length, 0); // MSG91 not called for dev dummy number

    const verified = await authService.mobileVerifyOtp({ phone: '8305804161', otp: '123456', role: 'beautician' });
    assert.ok(verified.accessToken);
    assert.equal(verified.user.role, 'beautician');
  });

  it('Disables dummy OTP bypass when NODE_ENV is production', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const sent = [];
      const cfg = makeConfig();
      const otpRepo = new OtpRepository(cfg);
      const smsService = {
        sendOtp: async (phone, otp) => {
          sent.push({ phone, otp });
          return { delivered: true };
        },
        sendEmailOtp: async () => true,
      };
      const userClient = {
        findOrCreateMobileUser: async ({ phone, role }) => ({ id: 'u3', phone, role, isActive: true }),
      };
      const jwtService = new JwtService(cfg.jwt.secret, cfg.jwt.expiresIn, cfg.jwt.refreshSecret, cfg.jwt.refreshExpiresIn);
      const authService = new AuthService(otpRepo, null, userClient, jwtService, smsService, cfg);

      await authService.mobileSendOtp({ phone: '8305804161', role: 'customer' });
      assert.equal(sent.length, 1); // MSG91 IS called in production
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('Admin OTP endpoints (/admin/send-otp & /admin/verify-otp) authenticate registered admins', async () => {
    const cfg = makeConfig();
    const otpRepo = new OtpRepository(cfg);
    const smsService = { sendOtp: async () => ({ delivered: true }), sendEmailOtp: async () => true };
    const userClient = {
      findByPhoneForAdminAuth: async (phone) => {
        if (String(phone).endsWith('8305804161')) {
          return { id: 'admin_1', name: 'Super Admin', phone: '8305804161', role: 'super_admin', isActive: true };
        }
        return null;
      },
      updateLastLogin: async (id) => ({ id, name: 'Super Admin', phone: '8305804161', role: 'super_admin', isActive: true }),
    };
    const jwtService = new JwtService(cfg.jwt.secret, cfg.jwt.expiresIn, cfg.jwt.refreshSecret, cfg.jwt.refreshExpiresIn);
    const authService = new AuthService(otpRepo, null, userClient, jwtService, smsService, cfg);
    const app = createApp({ authService });

    // Unregistered phone rejected
    const badRes = await request(app).post('/api/v1/auth/admin/send-otp').send({ phone: '9999999999' });
    assert.equal(badRes.status, 401);

    // Registered admin receives OTP
    const sendRes = await request(app).post('/api/v1/auth/admin/send-otp').send({ phone: '8305804161' });
    assert.equal(sendRes.status, 200);
    assert.equal(sendRes.body.success, true);

    // Verify with wrong OTP -> 400
    const wrongVerify = await request(app).post('/api/v1/auth/admin/verify-otp').send({ phone: '8305804161', otp: '111111' });
    assert.equal(wrongVerify.status, 400);

    // Verify with 123456 -> 200 + token + user
    const okVerify = await request(app).post('/api/v1/auth/admin/verify-otp').send({ phone: '8305804161', otp: '123456' });
    assert.equal(okVerify.status, 200);
    assert.ok(okVerify.body.data.accessToken);
    assert.equal(okVerify.body.data.user.role, 'super_admin');
  });

  it('SmsService resolves role-specific production app hashes and honors client appHash override', async () => {
    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({ type: 'success', message: 'req_hash_test' }),
      };
    };

    const sms = new SmsService('msg91', {
      authKey: 'test_auth_key',
      host: 'api.msg91.com',
      flowPath: '/api/v5/flow/',
      flowId: '63614b3dabf10640e61fa856',
      sender: 'Home Service',
      countryCode: '91',
      appHash: 'm4gqugoMXci',
      customerAppHash: 'm4gqugoMXci',
      beauticianAppHash: 'pPm44TBetJ+',
    }, mockFetch);

    // Fallback for customer role
    await sms.sendOtp('9876543210', '111222', 'login', { role: 'customer' });
    assert.equal(calls[0].recipients[0].appHash, 'm4gqugoMXci');
    assert.equal(calls[0].recipients[0].hash, 'm4gqugoMXci');
    assert.equal(calls[0].recipients[0].app_hash, 'm4gqugoMXci');

    // Fallback for beautician role
    await sms.sendOtp('9876543210', '333444', 'login', { role: 'beautician' });
    assert.equal(calls[1].recipients[0].appHash, 'pPm44TBetJ+');

    // Client-supplied appHash overrides role default (e.g. Play App Signing or debug build)
    await sms.sendOtp('9876543210', '555666', 'login', { role: 'beautician', appHash: '8ZJMdOO+ZN8' });
    assert.equal(calls[2].recipients[0].appHash, '8ZJMdOO+ZN8');
  });
});
