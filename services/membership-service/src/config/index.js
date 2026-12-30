import { loadServiceConfig } from '@getready/config';

function buildRedisUrl() {
  if (process.env.REDIS_URL) {
    return process.env.REDIS_URL;
  }
  if (process.env.REDIS_ENABLED === 'false' || !process.env.REDIS_HOST) {
    return null;
  }
  const auth = process.env.REDIS_PASSWORD
    ? `:${encodeURIComponent(process.env.REDIS_PASSWORD)}@`
    : '';
  return `redis://${auth}${process.env.REDIS_HOST}:${process.env.REDIS_PORT || 6379}`;
}

export const config = loadServiceConfig('membership-service', {
  port: parseInt(process.env.MEMBERSHIP_PORT || process.env.PORT || '3011', 10),
  mongoUri:
    process.env.DATABASE_URI ||
    process.env.MONGODB_URI ||
    process.env.MEMBERSHIP_MONGO_URI ||
    'mongodb://localhost:27017/getready_membership',
  redisUrl: buildRedisUrl(),
  ...(process.env.CORS_ORIGIN
    ? { corsOrigins: process.env.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean) }
    : {}),
  metricsEnabled: process.env.METRICS_ENABLED !== 'false',
});

export default config;
