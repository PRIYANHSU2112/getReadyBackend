import { describe, it, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import supertest from 'supertest';
import { createApp as createCatalogApp } from '../../services/catalog-service/src/app.js';
import { createApp as createCartApp } from '../../services/cart-service/src/app.js';
import { CatalogClient } from '../../services/cart-service/src/services/catalog-client.js';
import { CartService, resolveBenefitSelection } from '../../services/cart-service/src/services/cart.service.js';
import { AppError } from '../../packages/errors/index.js';

const SERVICE_ID = '65fc8e129182a1048b100001';
const INACTIVE_SERVICE_ID = '65fc8e129182a1048b100002';
const PACKAGE_ID = '65fc8e129182a1048b200001';
const PKG_ITEM_A = '65fc8e129182a1048b300001';
const PKG_ITEM_B = '65fc8e129182a1048b300002';
const PKG_ITEM_C = '65fc8e129182a1048b300003';

const approvedService = {
  _id: SERVICE_ID,
  name: 'Classic Facial',
  price: 999,
  discountedPrice: 799,
  durationMinMinutes: 45,
  durationMaxMinutes: 60,
  thumbnail: { url: 'https://cdn.example.com/facial.jpg', publicId: 'facial' },
  badges: ['Bestseller'],
  ratingAvg: 4.8,
  ratingCount: 0,
  homeVisitFee: 99,
  status: 'APPROVED',
  isActive: true,
  deletedAt: null,
};

const approvedPackage = {
  _id: PACKAGE_ID,
  name: 'Bridal Glow',
  price: 4999,
  originalPrice: 6999,
  discountedPrice: null,
  minSelectCount: 2,
  maxSelectCount: 3,
  thumbnail: { url: 'https://cdn.example.com/bridal.jpg', publicId: 'bridal' },
  ratingAvg: 4.9,
  ratingCount: 12,
  status: 'APPROVED',
  isActive: true,
  items: [
    { serviceId: PKG_ITEM_A, name: 'HD Makeup', isMandatory: true, durationMinMinutes: 90 },
    { serviceId: PKG_ITEM_B, name: 'Hair Spa', isDefaultSelected: true, durationMinMinutes: 45 },
    { serviceId: PKG_ITEM_C, name: 'Manicure', isDefaultSelected: false, durationMinMinutes: 30 },
  ],
};

describe('F1: cart-service ↔ catalog-service contract (real catalog router)', () => {
  let catalogServer;
  let catalogClient;

  beforeAll(async () => {
    const catalogApp = createCatalogApp({
      catalogItemService: {
        getById: jest.fn(async (id) => {
          if (id === SERVICE_ID) return approvedService;
          if (id === INACTIVE_SERVICE_ID) return { ...approvedService, _id: INACTIVE_SERVICE_ID, status: 'PENDING_APPROVAL' };
          throw new AppError('Service not found', 404, 'NOT_FOUND');
        }),
      },
      packageService: {
        getPublicById: jest.fn(async (id) => {
          if (id === PACKAGE_ID) return approvedPackage;
          throw new AppError('Package not found', 404, 'NOT_FOUND');
        }),
      },
      hygieneKitService: {
        getDefaultKit: jest.fn(async () => ({ title: 'Safety Kit', price: 59, isDefault: true })),
      },
    });
    await new Promise((resolve) => {
      catalogServer = catalogApp.listen(0, '127.0.0.1', resolve);
    });
    catalogClient = new CatalogClient(`http://127.0.0.1:${catalogServer.address().port}`);
  });

  afterAll((done) => {
    catalogServer.close(done);
  });

  it('fetches an approved service through a route catalog-service actually serves', async () => {
    const service = await catalogClient.getServiceById(SERVICE_ID);
    expect(service.name).toBe('Classic Facial');
  });

  it('refuses a service that is not approved/active', async () => {
    await expect(catalogClient.getServiceById(INACTIVE_SERVICE_ID)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('maps a missing service to 404', async () => {
    await expect(catalogClient.getServiceById('65fc8e129182a1048b10ffff')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('fetches a package through the public package route', async () => {
    const pkg = await catalogClient.getPackageById(PACKAGE_ID);
    expect(pkg.items).toHaveLength(3);
  });

  it('fetches the default hygiene kit (price used for the kit line)', async () => {
    const kit = await catalogClient.getDefaultHygieneKit();
    expect(kit.price).toBe(59);
  });
});

describe('F2/F3: server-side cart pricing and benefits', () => {
  let store;
  let repo;
  let catalog;
  let wallet;
  let promotions;
  let service;

  const USER = '65fc8e129182a1048b111002';

  beforeEach(() => {
    store = null;
    const newCart = () => ({
      _id: 'cart_1',
      userId: USER,
      items: [],
      hygieneKit: null,
      benefits: {},
      pricing: null,
    });
    repo = {
      findByUserId: jest.fn(async () => (store ? JSON.parse(JSON.stringify(store)) : null)),
      createForUser: jest.fn(async () => newCart()),
      save: jest.fn(async (cart) => {
        // Give new lines stable ids, like Mongo subdocuments
        cart.items.forEach((item, idx) => { item._id = item._id || `line_${idx}`; });
        store = JSON.parse(JSON.stringify(cart));
        return cart;
      }),
      deleteByUserId: jest.fn(async () => { store = null; }),
    };
    catalog = {
      getServiceById: jest.fn(async () => approvedService),
      getPackageById: jest.fn(async () => approvedPackage),
      getDefaultHygieneKit: jest.fn(async () => ({ title: 'Safety Kit', price: 59, isDefault: true })),
    };
    wallet = {
      getBalances: jest.fn(async () => ({ points: 1000, cashbackBalance: 150 })),
      getLoyaltyRules: jest.fn(async () => ({ redeemRatio: 0.1, earnRatio: 0.1, minPointsToRedeem: 100, maxRedeemPercentage: 50 })),
    };
    promotions = {
      quoteCart: jest.fn(async ({ code }) => {
        if (code === 'SAVE100') return { code, discountAmount: 100 };
        throw new AppError(`Promotion code '${code}' is invalid or expired`, 400, 'CART_BENEFIT_CONFLICT');
      }),
    };
    const membership = { getActivePlan: jest.fn(async () => null), checkUserMembership: jest.fn(async () => null) };
    service = new CartService(repo, catalog, null, membership, wallet, promotions);
  });

  it('snapshots the thumbnail URL and does not invent a rating for an unreviewed service', async () => {
    const cart = await service.addItem(USER, { itemType: 'SERVICE', refId: SERVICE_ID, quantity: 1 });
    const line = cart.items[0];
    expect(line.snapshot.thumbnail).toBe('https://cdn.example.com/facial.jpg');
    expect(line.snapshot.rating).toBeNull();
    expect(line.snapshot.unitPrice).toBe(799);
    expect(line.snapshot.mrp).toBe(999);
  });

  it('uses the catalog hygiene kit price instead of a hard-coded 49', async () => {
    const cart = await service.addItem(USER, { itemType: 'SERVICE', refId: SERVICE_ID, quantity: 1 });
    expect(cart.pricing.hygieneKitTotal).toBe(59);
  });

  it('names package services from the package items and pre-selects mandatory + default ones', async () => {
    const cart = await service.addItem(USER, { itemType: 'PACKAGE', refId: PACKAGE_ID, quantity: 1 });
    expect(cart.items[0].selectedServices.map((s) => s.name)).toEqual(['HD Makeup', 'Hair Spa']);
  });

  it('applies a coupon discount quoted by the Promotion engine', async () => {
    await service.addItem(USER, { itemType: 'SERVICE', refId: SERVICE_ID, quantity: 2 });
    const cart = await service.updateBenefits(USER, { couponCode: 'save100' });

    expect(promotions.quoteCart).toHaveBeenCalledWith(expect.objectContaining({ code: 'SAVE100', userId: USER, cartAmount: 1598 }));
    expect(cart.pricing.couponDiscount).toBe(100);
    expect(cart.benefits.couponCode).toBe('SAVE100');
  });

  it('rejects an invalid coupon with the Promotion engine message and does not save it', async () => {
    await service.addItem(USER, { itemType: 'SERVICE', refId: SERVICE_ID, quantity: 1 });
    const saves = repo.save.mock.calls.length;

    await expect(service.updateBenefits(USER, { couponCode: 'BOGUS' }))
      .rejects.toMatchObject({ statusCode: 400, message: "Promotion code 'BOGUS' is invalid or expired" });
    expect(repo.save.mock.calls.length).toBe(saves);
  });

  it('drops a saved coupon that stopped qualifying and reports why', async () => {
    await service.addItem(USER, { itemType: 'SERVICE', refId: SERVICE_ID, quantity: 1 });
    await service.updateBenefits(USER, { couponCode: 'SAVE100' });
    promotions.quoteCart.mockRejectedValueOnce(new AppError('Minimum order amount of ₹999 required', 400, 'CART_BENEFIT_CONFLICT'));

    const cart = await service.getCart(USER);
    expect(cart.pricing.couponDiscount).toBe(0);
    expect(cart.benefits.couponError).toBe('Minimum order amount of ₹999 required');
  });

  it('redeems points from the wallet-service balance and rules, not client-supplied values', async () => {
    await service.addItem(USER, { itemType: 'SERVICE', refId: SERVICE_ID, quantity: 1 });
    const cart = await service.updateBenefits(USER, { usePoints: true });

    // 1000 pts × 0.1 = ₹100 available; capped at 50% of payable
    expect(wallet.getBalances).toHaveBeenCalledWith(USER);
    expect(cart.pricing.pointsDeduction).toBe(100);
    expect(cart.benefits.pointsBalance).toBe(1000);
  });

  it('uses cashback from the wallet-service balance', async () => {
    await service.addItem(USER, { itemType: 'SERVICE', refId: SERVICE_ID, quantity: 1 });
    const cart = await service.updateBenefits(USER, { useCashback: true });
    expect(cart.pricing.cashbackDeduction).toBe(150);
  });

  it('keeps coupon, points and cashback mutually exclusive (last selection wins)', async () => {
    expect(resolveBenefitSelection({ couponCode: 'SAVE100' }, { useCashback: true }))
      .toMatchObject({ couponCode: null, usePoints: false, useCashback: true });
    expect(resolveBenefitSelection({ usePoints: true }, { couponCode: 'save100' }))
      .toMatchObject({ couponCode: 'SAVE100', usePoints: false, useCashback: false });
    expect(resolveBenefitSelection({ couponCode: 'SAVE100', useCashback: false }, { usePoints: true }))
      .toMatchObject({ couponCode: null, usePoints: true, useCashback: false });
  });

  it('syncCart replaces the cart instead of duplicating lines', async () => {
    await service.addItem(USER, { itemType: 'SERVICE', refId: SERVICE_ID, quantity: 1 });
    const cart = await service.syncCart(USER, [{ itemType: 'SERVICE', refId: SERVICE_ID, quantity: 2 }]);
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0].quantity).toBe(2);
  });

  it('rejects package selections that are outside the package or drop a mandatory service', async () => {
    const cart = await service.addItem(USER, { itemType: 'PACKAGE', refId: PACKAGE_ID, quantity: 1 });
    const lineId = cart.items[0].id;

    await expect(service.updatePackageSelections(USER, lineId, [
      { serviceId: PKG_ITEM_A, name: 'HD Makeup' },
      { serviceId: '65fc8e129182a1048b39ffff', name: 'Free Massage' },
    ])).rejects.toMatchObject({ statusCode: 400, code: 'CART_INVALID_SELECTION' });

    await expect(service.updatePackageSelections(USER, lineId, [
      { serviceId: PKG_ITEM_B, name: 'Hair Spa' },
      { serviceId: PKG_ITEM_C, name: 'Manicure' },
    ])).rejects.toMatchObject({ statusCode: 400, code: 'CART_INVALID_SELECTION' });

    const ok = await service.updatePackageSelections(USER, lineId, [
      { serviceId: PKG_ITEM_A, name: 'ignored client name' },
      { serviceId: PKG_ITEM_C, name: 'ignored' },
    ]);
    expect(ok.items[0].selectedServices.map((s) => s.name)).toEqual(['HD Makeup', 'Manicure']);
  });

  it('F3: the cart HTTP API answers 401 (not 500) without an identity', async () => {
    const app = createCartApp(null, { cartService: service });
    const anonymous = await supertest(app).get('/api/v1/cart');
    const authed = await supertest(app).get('/api/v1/cart').set('x-user-id', USER);

    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error.code).toBe('UNAUTHORIZED');
    expect(authed.status).toBe(200);
  });
});
