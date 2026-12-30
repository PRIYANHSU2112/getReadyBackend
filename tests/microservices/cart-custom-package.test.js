import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { CartService } from '../../services/cart-service/src/services/cart.service.js';

const USER = '65fc8e129182a1048b111002';
const PACKAGE_ID = '65fc8e129182a1048b200001';
const A = '65fc8e129182a1048b300001', B = '65fc8e129182a1048b300002', C = '65fc8e129182a1048b300003';
const pkg = {
  _id: PACKAGE_ID, name: 'Bliss', price: 999, originalPrice: 1332, packageType: 'CUSTOM', selectCount: 2,
  minSelectCount: 2, maxSelectCount: 2, status: 'APPROVED', isActive: true,
  items: [A, B, C].map((id, i) => ({ serviceId: id, name: `S${i}`, isMandatory: false, isDefaultSelected: false, durationMinMinutes: 30 })),
};
let store, service;
beforeEach(() => {
  store = null;
  const repo = {
    findByUserId: jest.fn(async () => (store ? JSON.parse(JSON.stringify(store)) : null)),
    createForUser: jest.fn(async () => ({ _id: 'c', userId: USER, items: [], hygieneKit: null, benefits: {}, pricing: null })),
    save: jest.fn(async (cart) => { cart.items.forEach((it, i) => { it._id = it._id || `line_${i}`; }); store = JSON.parse(JSON.stringify(cart)); return cart; }),
  };
  const catalog = { getPackageById: jest.fn(async () => pkg), getDefaultHygieneKit: jest.fn(async () => ({ title: 'Kit', price: 59 })) };
  const wallet = { getBalances: jest.fn(async () => ({ points: 0, cashbackBalance: 0 })), getLoyaltyRules: jest.fn(async () => ({})) };
  const membership = { getActivePlan: jest.fn(async () => null), checkUserMembership: jest.fn(async () => null) };
  service = new CartService(repo, catalog, null, membership, wallet, { quoteCart: jest.fn() });
});
const add = (ids) => service.addItem(USER, { itemType: 'PACKAGE', refId: PACKAGE_ID, quantity: 1, selectedServiceIds: ids });
describe('custom package', () => {
  it('adds only chosen services at flat price', async () => {
    const cart = await add([A, C]);
    expect(cart.items[0].selectedServices.map((s) => s.name)).toEqual(['S0', 'S2']);
    expect(cart.items[0].packageMeta).toMatchObject({ packageType: 'CUSTOM', selectCount: 2 });
    expect(cart.items[0].snapshot.unitPrice).toBe(999);
  });
  it('rejects wrong counts / foreign ids', async () => {
    for (const ids of [[], [A], [A, B, C], [A, '65fc8e129182a1048b39ffff']])
      await expect(add(ids)).rejects.toMatchObject({ statusCode: 400, code: 'CART_INVALID_SELECTION' });
  });
  it('separates different picks, merges identical', async () => {
    await add([A, B]); await add([A, C]);
    const cart = await add([B, A]);
    expect(cart.items).toHaveLength(2);
    expect(cart.items.some((i) => i.quantity === 2)).toBe(true);
  });
});
