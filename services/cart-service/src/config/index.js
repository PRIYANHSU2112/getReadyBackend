import { loadServiceConfig } from '@getready/config';

export const config = loadServiceConfig('cart-service', {
  // Defaults match the gateway's service map (api-gateway/src/config/index.js)
  port: parseInt(process.env.CART_SERVICE_PORT || process.env.PORT || '3006', 10),
  database: {
    uri: process.env.DATABASE_URI,
  },
  catalogServiceUrl: process.env.CATALOG_SERVICE_URL || 'http://localhost:3004',
  userServiceUrl: process.env.USER_SERVICE_URL || 'http://localhost:3002',
  walletServiceUrl: process.env.WALLET_SERVICE_URL || 'http://localhost:3008',
  membershipServiceUrl: process.env.MEMBERSHIP_SERVICE_URL || 'http://localhost:3011',
});
