import express from 'express';
import jwt from 'jsonwebtoken';
import supertest from 'supertest';
import { createApp as createGatewayApp } from '../../services/api-gateway/src/app.js';
import { config as gatewayConfig } from '../../services/api-gateway/src/config/index.js';
import { resolveAccess, ACCESS } from '../../services/api-gateway/src/middleware/accessPolicy.js';

const SERVICE_KEYS = [
  'auth', 'user', 'beautician', 'catalog', 'booking', 'cart',
  'payment', 'wallet', 'notification', 'content', 'membership', 'search',
];

const signAccess = (claims, options = {}) =>
  jwt.sign(claims, gatewayConfig.jwt.secret, { expiresIn: '1h', ...options });

describe('Gateway security: identity headers & access guard (S1, S10)', () => {
  let echoServer;
  let gatewayApp;
  const customerToken = signAccess({ sub: 'customer-1', role: 'customer', phone: '+919876543210' });
  const adminToken = signAccess({ sub: 'admin-1', role: 'admin', email: 'admin@example.com' });
  const beauticianToken = signAccess({ sub: 'beautician-1', role: 'beautician' });

  beforeAll(async () => {
    // Downstream stand-in: reports exactly which identity headers reached the service
    const echo = express();
    echo.all('*', (req, res) => {
      res.json({
        success: true,
        data: {
          path: req.originalUrl,
          userId: req.headers['x-user-id'] || null,
          role: req.headers['x-user-role'] || null,
        },
      });
    });
    await new Promise((resolve) => {
      echoServer = echo.listen(0, '127.0.0.1', resolve);
    });
    const echoUrl = `http://127.0.0.1:${echoServer.address().port}`;
    const services = Object.fromEntries(SERVICE_KEYS.map((key) => [key, echoUrl]));
    gatewayApp = createGatewayApp({ services });
  });

  afterAll((done) => {
    echoServer.close(done);
  });

  describe('S1: client-supplied identity headers are never trusted', () => {
    it('rejects a protected route that only carries a spoofed x-user-id (no token)', async () => {
      const res = await supertest(gatewayApp)
        .get('/api/v1/cart')
        .set('x-user-id', 'victim-user')
        .set('x-user-role', 'admin');

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('forwards the token identity, not the spoofed header, when both are sent', async () => {
      const res = await supertest(gatewayApp)
        .get('/api/v1/cart')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('x-user-id', 'victim-user')
        .set('x-user-role', 'admin');

      expect(res.status).toBe(200);
      expect(res.body.data.userId).toBe('customer-1');
      expect(res.body.data.role).toBe('customer');
    });

    it('strips spoofed identity headers on public routes too', async () => {
      const res = await supertest(gatewayApp)
        .get('/api/v1/categories/public')
        .set('x-user-id', 'victim-user')
        .set('x-user-role', 'admin');

      expect(res.status).toBe(200);
      expect(res.body.data.userId).toBeNull();
      expect(res.body.data.role).toBeNull();
    });

    it('does not advertise x-user-* headers as CORS-allowed', async () => {
      const res = await supertest(gatewayApp)
        .options('/api/v1/cart')
        .set('Origin', 'http://localhost:5173')
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'authorization,x-user-id');

      const allowed = String(res.headers['access-control-allow-headers'] || '').toLowerCase();
      expect(allowed).toContain('authorization');
      expect(allowed).not.toContain('x-user-id');
    });
  });

  describe('Token validation', () => {
    it('returns TOKEN_EXPIRED for an expired access token on a protected route', async () => {
      const expired = signAccess({ sub: 'customer-1', role: 'customer' }, { expiresIn: -10 });
      const res = await supertest(gatewayApp).get('/api/v1/bookings/my').set('Authorization', `Bearer ${expired}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('TOKEN_EXPIRED');
    });

    it('rejects a refresh token used as an access token', async () => {
      const refreshLike = signAccess({ sub: 'customer-1', role: 'customer', tokenType: 'refresh' });
      const res = await supertest(gatewayApp).get('/api/v1/bookings/my').set('Authorization', `Bearer ${refreshLike}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('TOKEN_INVALID');
    });

    it('rejects a token signed with a different secret', async () => {
      const forged = jwt.sign({ sub: 'admin-1', role: 'super_admin' }, 'some-other-secret-value-123456');
      const res = await supertest(gatewayApp).get('/api/v1/users').set('Authorization', `Bearer ${forged}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('TOKEN_INVALID');
    });

    it('keeps public routes reachable even when a stale token is sent', async () => {
      const expired = signAccess({ sub: 'customer-1', role: 'customer' }, { expiresIn: -10 });
      const res = await supertest(gatewayApp).get('/api/v1/home/feed').set('Authorization', `Bearer ${expired}`);

      expect(res.status).toBe(200);
      expect(res.body.data.userId).toBeNull();
    });
  });

  describe('S10: admin-only routes reject customers and beauticians', () => {
    const adminOnly = [
      ['get', '/api/v1/users'],
      ['delete', '/api/v1/users/some-user-id'],
      ['post', '/api/v1/users/internal/set-password-by-email'],
      ['post', '/api/v1/users/internal/auth-lookup-email'],
      ['post', '/api/v1/wallet/points/add'],
      ['post', '/api/v1/wallet/abc/adjust'],
      ['put', '/api/v1/wallet/loyalty-rules'],
      ['post', '/api/v1/memberships/webhook-activate'],
      ['post', '/api/v1/memberships/loyalty-ledger/adjust'],
      ['get', '/api/v1/beauticians/64b000000000000000000001'],
      ['post', '/api/v1/notifications/broadcast'],
      ['post', '/api/v1/search/admin/reindex'],
      ['post', '/api/v1/home/feed/refresh'],
      ['post', '/api/v1/coupons/redeem'],
      ['get', '/api/v1/bookings'],
      ['get', '/api/v1/bookings/analytics/dashboard/kpis'],
      ['get', '/api/v1/bookings/operations/live'],
      ['post', '/api/v1/bookings/b1/assign'],
      ['patch', '/api/v1/bookings/b1/reschedule'],
      ['post', '/api/v1/bookings/b1/complete'],
      ['get', '/api/v1/payments'],
      ['post', '/api/v1/payments/p1/refund'],
      ['get', '/api/v1/admin/promotions'],
      ['get', '/api/v1/support/admin/stats'],
      ['patch', '/api/v1/support/t1'],
      ['delete', '/api/v1/support/t1'],
      ['get', '/admin/calendar'],
    ];

    it.each(adminOnly)('%s %s → 403 for a customer', async (method, path) => {
      const res = await supertest(gatewayApp)[method](path).set('Authorization', `Bearer ${customerToken}`);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it.each(adminOnly)('%s %s → 401 without a token', async (method, path) => {
      const res = await supertest(gatewayApp)[method](path);
      expect(res.status).toBe(401);
    });

    it.each(adminOnly)('%s %s → reaches the service for an admin', async (method, path) => {
      const res = await supertest(gatewayApp)[method](path).set('Authorization', `Bearer ${adminToken}`);
      expect(res.status).toBe(200);
      expect(res.body.data.userId).toBe('admin-1');
    });

    it('lets a customer read support tickets (content-service scopes them to the caller)', async () => {
      const list = await supertest(gatewayApp)
        .get('/api/v1/support')
        .set('Authorization', `Bearer ${customerToken}`);
      const byId = await supertest(gatewayApp)
        .get('/api/v1/support/TCK-000123')
        .set('Authorization', `Bearer ${customerToken}`);

      expect(list.status).toBe(200);
      expect(list.body.data.userId).toBe('customer-1');
      expect(byId.status).toBe(200);
    });

    it('still requires a token to read support tickets', async () => {
      const res = await supertest(gatewayApp).get('/api/v1/support');
      expect(res.status).toBe(401);
    });

    it('lets beauticians edit their own catalog services but not approve them', async () => {
      const create = await supertest(gatewayApp).post('/api/v1/services').set('Authorization', `Bearer ${beauticianToken}`);
      const approve = await supertest(gatewayApp).post('/api/v1/services/s1/approve').set('Authorization', `Bearer ${beauticianToken}`);
      const customerCreate = await supertest(gatewayApp).post('/api/v1/services').set('Authorization', `Bearer ${customerToken}`);

      expect(create.status).toBe(200);
      expect(approve.status).toBe(403);
      expect(customerCreate.status).toBe(403);
    });
  });

  describe('Customer app routes stay reachable for a logged-in customer', () => {
    const customerRoutes = [
      ['get', '/api/v1/users/me'],
      ['patch', '/api/v1/users/me'],
      ['get', '/api/v1/addresses'],
      ['get', '/api/v1/members'],
      ['get', '/api/v1/cart'],
      ['post', '/api/v1/cart/items'],
      ['get', '/api/v1/bookings/my'],
      ['get', '/api/v1/bookings/b1'],
      ['post', '/api/v1/bookings/b1/cancel'],
      ['get', '/api/v1/slots/available'],
      ['post', '/api/v1/slots/hold'],
      ['post', '/api/v1/payments/create-order'],
      ['post', '/api/v1/payments/verify'],
      ['get', '/api/v1/wallet/me'],
      ['get', '/api/v1/wallet/transactions'],
      ['post', '/api/v1/wallet/topup/create-order'],
      ['get', '/api/v1/memberships/my-status'],
      ['post', '/api/v1/memberships/subscribe'],
      ['post', '/api/v1/offers/quote'],
      ['get', '/api/v1/notifications'],
      ['get', '/api/v1/home/summary'],
      ['post', '/api/v1/reviews'],
      ['post', '/api/v1/support'],
      ['post', '/api/v1/blogs/b1/like'],
    ];

    it.each(customerRoutes)('%s %s → reaches the service with the customer identity', async (method, path) => {
      const res = await supertest(gatewayApp)[method](path).set('Authorization', `Bearer ${customerToken}`);
      expect(res.status).toBe(200);
      expect(res.body.data.userId).toBe('customer-1');
    });

    it.each(customerRoutes)('%s %s → 401 without a token', async (method, path) => {
      const res = await supertest(gatewayApp)[method](path);
      expect(res.status).toBe(401);
    });
  });

  describe('Public allow-list (customer app before login + website)', () => {
    const publicRoutes = [
      ['GET', '/api/v1/auth/mobile/send-otp'],
      ['POST', '/api/v1/auth/mobile/verify-otp'],
      ['POST', '/api/v1/auth/refresh-token'],
      ['POST', '/api/v1/payments/webhook'],
      ['POST', '/api/v1/wallet/webhook/razorpay'],
      ['GET', '/api/v1/home/banners'],
      ['GET', '/api/v1/home/feed'],
      ['GET', '/api/v1/categories/public'],
      ['GET', '/api/v1/services/public/category/c1'],
      ['GET', '/api/v1/packages/public/p1'],
      ['GET', '/api/v1/filters/public'],
      ['GET', '/api/v1/hygiene-kits/default'],
      ['GET', '/api/v1/blogs'],
      ['GET', '/api/v1/blogs/home'],
      ['GET', '/api/v1/blogs/abc123'],
      ['GET', '/api/v1/faq'],
      ['GET', '/api/v1/company/policies/privacy'],
      ['GET', '/api/v1/landing/config'],
      ['GET', '/api/v1/search'],
      ['GET', '/api/v1/search/autocomplete'],
      ['GET', '/api/v1/memberships/plans'],
      ['GET', '/api/v1/wallet/loyalty-rules'],
      ['GET', '/api/v1/offers/eligible'],
      ['GET', '/api/v1/beauticians/public'],
      ['GET', '/api/v1/coupons/public'],
      ['GET', '/api/v1/reviews/public'],
      ['GET', '/api/v1/faq/public'],
      ['GET', '/api/v1/settings/pincode/check'],
    ];

    it.each(publicRoutes)('%s %s is public', (method, path) => {
      expect(resolveAccess(method, path)).toBe(ACCESS.PUBLIC);
    });

    it('does not expose blog management or content writes publicly', () => {
      expect(resolveAccess('GET', '/api/v1/blogs/manage')).toBe(ACCESS.ADMIN);
      expect(resolveAccess('POST', '/api/v1/blogs')).toBe(ACCESS.ADMIN);
      expect(resolveAccess('PUT', '/api/v1/company')).toBe(ACCESS.ADMIN);
      expect(resolveAccess('PATCH', '/api/v1/landing')).toBe(ACCESS.ADMIN);
    });

    it('requires login for any unlisted /api/v1 route (deny-by-default)', () => {
      expect(resolveAccess('GET', '/api/v1/some-new-endpoint')).toBe(ACCESS.AUTH);
    });

    it('leaves gateway health routes outside the guard', async () => {
      const res = await supertest(gatewayApp).get('/health');
      expect(res.status).toBe(200);
    });
  });
});
