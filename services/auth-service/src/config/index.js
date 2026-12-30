import { loadServiceConfig } from '@getready/config';

const normalizeDigits = (val = '') => String(val).replace(/\D/g, '').slice(-10);

export const config = loadServiceConfig('auth-service', {
  port: parseInt(process.env.AUTH_PORT || '3001', 10),
  mongoUri: process.env.DATABASE_URI,
  userServiceUrl: process.env.USER_SERVICE_URL || 'http://localhost:3002',
  otp: {
    ttlSeconds: parseInt(process.env.OTP_TTL_SECONDS || '300', 10),
    length: parseInt(process.env.OTP_LENGTH || '6', 10),
    maxAttempts: parseInt(process.env.OTP_MAX_ATTEMPTS || '5', 10),
    resendCooldownSeconds: parseInt(process.env.OTP_RESEND_COOLDOWN_SECONDS || '30', 10),
    maxResendsPerHour: parseInt(process.env.OTP_MAX_RESENDS_PER_HOUR || '3', 10),
  },
  smsProvider: process.env.SMS_PROVIDER || 'console',
  msg91: {
    authKey: process.env.MSG91_AUTH_KEY || process.env.MSG_KEY || '',
    host: process.env.MSG91_HOST || 'api.msg91.com',
    flowPath: process.env.MSG91_FLOW_PATH || '/api/v5/flow/',
    flowId: process.env.MSG91_FLOW_ID || '',
    sender: process.env.MSG91_SENDER || '',
    countryCode: process.env.MSG91_COUNTRY_CODE || '91',
    appHash: process.env.OTP_APP_HASH || '',
    customerAppHash: process.env.OTP_APP_HASH_CUSTOMER || '',
    beauticianAppHash: process.env.OTP_APP_HASH_BEAUTICIAN || '',
  },
  dummyOtp: {
    enabled:
      process.env.NODE_ENV !== 'production' &&
      String(process.env.DEV_DUMMY_OTP_ENABLED || '').toLowerCase() === 'true',
    phone: normalizeDigits(process.env.DEV_DUMMY_OTP_PHONE || '8305804161'),
    code: String(process.env.DEV_DUMMY_OTP_CODE || '123456'),
  },
});

export default config;
