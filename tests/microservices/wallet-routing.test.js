import express from 'express';
import jwt from 'jsonwebtoken';
import supertest from 'supertest';
import { createApp as createGatewayApp } from '../../services/api-gateway/src/app.js';
import { config as gatewayConfig } from '../../services/api-gateway/src/config/index.js';

const SERVICE_KEYS = [
  'auth', 'user', 'beautician', 'catalog', 'booking', 'cart',
  'payment', 'wallet', 'notification', 'content', 'membership', 'search',
];

const beauticianToken = jwt.sign({ sub: 'beautician-1', role: 'beautician' }, gatewayConfig.jwt.secret, {
  expiresIn: '1h',
});

/**
 * Regression guard: /api/v1/beautician/wallet must reach wallet-service, not the
 * generic /api/v1/beautician mount that precedes it in the routing table.
 */
describe('Gateway routing: beautician wallet is not swallowed by /api/v1/beautician', () => {
  const servers = [];
  let gatewayApp;

  const startNamed = async (name) => {
    const app = express();
    app.all('*', (req, res) => res.json({ success: true, data: { service: name, path: req.originalUrl } }));
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
  };

  beforeAll(async () => {
    const beauticianUrl = await startNamed('beautician-service');
    const walletUrl = await startNamed('wallet-service');
    const otherUrl = await startNamed('other-service');

    const services = Object.fromEntries(SERVICE_KEYS.map((key) => [key, otherUrl]));
    services.beautician = beauticianUrl;
    services.wallet = walletUrl;
    gatewayApp = createGatewayApp({ services });
  });

  afterAll(async () => {
    await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  });

  const asBeautician = (path) =>
    supertest(gatewayApp).get(path).set('Authorization', `Bearer ${beauticianToken}`);

  it.each([
    '/api/v1/beautician/wallet',
    '/api/v1/beautician/wallet/dashboard',
    '/api/v1/beautician/wallet/transactions',
    '/api/v1/beautician/wallet/payout-config',
  ])('routes %s to wallet-service', async (path) => {
    const res = await asBeautician(path);
    expect(res.status).toBe(200);
    expect(res.body.data.service).toBe('wallet-service');
    expect(res.body.data.path).toBe(path);
  });

  it('routes the top-up order endpoint to wallet-service', async () => {
    const res = await supertest(gatewayApp)
      .post('/api/v1/wallet/topup/create-order')
      .set('Authorization', `Bearer ${beauticianToken}`)
      .send({ amount: 500 });
    expect(res.body.data.service).toBe('wallet-service');
  });

  it('still routes other beautician paths to beautician-service', async () => {
    const res = await asBeautician('/api/v1/beautician/me');
    expect(res.body.data.service).toBe('beautician-service');
  });
});
