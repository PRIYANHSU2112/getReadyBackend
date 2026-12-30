/**
 * Live-DB test: Fixed vs Custom package lifecycle against the real Mongo package model (getready_test DB).
 * Admin create/update/list -> public listing by type -> cart add with selected services -> soft delete.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import mongoose from 'mongoose';
import { PackageService } from '../../services/catalog-service/src/services/catalog.services.js';
import { PackageRepository } from '../../services/catalog-service/src/repositories/catalog.repositories.js';
import { PackageModel } from '../../services/catalog-service/src/models/package.model.js';
import { CartService } from '../../services/cart-service/src/services/cart.service.js';

const RUN = `t${Date.now()}`;
const USER = String(new mongoose.Types.ObjectId());
const CATEGORY = new mongoose.Types.ObjectId();
const svc = () => String(new mongoose.Types.ObjectId());
const [S1, S2, S3] = [svc(), svc(), svc()];
const items = [S1, S2, S3].map((serviceId, i) => ({ serviceId, name: `Svc ${i + 1}`, durationMinMinutes: 20 + i * 10 }));
const base = { categoryId: String(CATEGORY), price: 999, originalPrice: 1332, status: 'APPROVED', isActive: true };

describe('Fixed vs Custom packages (live DB)', () => {
  let packages;
  let created = [];

  beforeAll(async () => {
    await mongoose.connect(process.env.DATABASE_URI, { serverSelectionTimeoutMS: 20000 });
    packages = new PackageService(new PackageRepository(), null, null);
  });

  afterAll(async () => {
    await PackageModel.deleteMany({ slug: new RegExp(`^${RUN}-`) });
    await mongoose.disconnect();
  });

  it('creates a FIXED package: all services included and mandatory', async () => {
    const pkg = await packages.create({ ...base, name: 'Fixed', slug: `${RUN}-fixed`, packageType: 'FIXED', items });
    created.push(pkg);
    expect(pkg.packageType).toBe('FIXED');
    expect(pkg.selectCount).toBeNull();
    expect(pkg.items.every((i) => i.isMandatory && i.isDefaultSelected)).toBe(true);
  });

  it('creates a CUSTOM package: admin-defined N, services become choices', async () => {
    const pkg = await packages.create({ ...base, name: 'Custom', slug: `${RUN}-custom`, packageType: 'CUSTOM', selectCount: 2, items });
    created.push(pkg);
    expect(pkg.packageType).toBe('CUSTOM');
    expect(pkg.selectCount).toBe(2);
    expect([pkg.minSelectCount, pkg.maxSelectCount]).toEqual([2, 2]);
    expect(pkg.items.every((i) => !i.isMandatory && !i.isDefaultSelected)).toBe(true);
  });

  it('refuses a CUSTOM package with no count or a count above the listed services', async () => {
    const bad = (extra) => packages.create({ ...base, name: 'Bad', slug: `${RUN}-bad`, packageType: 'CUSTOM', items, ...extra });
    await expect(bad({})).rejects.toMatchObject({ statusCode: 400 });
    await expect(bad({ selectCount: 5 })).rejects.toMatchObject({ statusCode: 400 });
    expect(await PackageModel.countDocuments({ slug: `${RUN}-bad` })).toBe(0);
  });

  it('lists public packages by type (this is what the app calls)', async () => {
    const slugs = async (type) => (await packages.listPublic({ type })).map((p) => p.slug).filter((s) => s.startsWith(RUN));
    expect(await slugs('CUSTOM')).toEqual([`${RUN}-custom`]);
    expect(await slugs('FIXED')).toEqual([`${RUN}-fixed`]);
    expect((await slugs(undefined)).sort()).toEqual([`${RUN}-custom`, `${RUN}-fixed`]);
  });

  it('admin list filters by type and search', async () => {
    const custom = await packages.listAdmin({ type: 'CUSTOM', search: RUN, limit: '50' });
    expect(custom.items.map((p) => p.slug)).toEqual([`${RUN}-custom`]);
    const fixed = await packages.listAdmin({ type: 'FIXED', search: RUN, limit: '50' });
    expect(fixed.items.map((p) => p.slug)).toEqual([`${RUN}-fixed`]);
  });

  describe('cart', () => {
    let cart;
    let store;
    beforeEach(() => {
      store = null;
      const repo = {
        findByUserId: jest.fn(async () => (store ? JSON.parse(JSON.stringify(store)) : null)),
        createForUser: jest.fn(async () => ({ _id: 'c', userId: USER, items: [], hygieneKit: null, benefits: {}, pricing: null })),
        save: jest.fn(async (c) => { c.items.forEach((it, i) => { it._id = it._id || `line_${i}`; }); store = JSON.parse(JSON.stringify(c)); return c; }),
      };
      // Reads the real package from Mongo, exactly like the public route would return it.
      const catalog = {
        getPackageById: jest.fn(async (id) => packages.getPublicById(String(id))),
        getDefaultHygieneKit: jest.fn(async () => ({ title: 'Kit', price: 59 })),
      };
      const wallet = { getBalances: jest.fn(async () => ({ points: 0, cashbackBalance: 0 })), getLoyaltyRules: jest.fn(async () => ({})) };
      const membership = { getActivePlan: jest.fn(async () => null), checkUserMembership: jest.fn(async () => null) };
      cart = new CartService(repo, catalog, null, membership, wallet, { quoteCart: jest.fn() });
    });

    const customId = () => String(created[1]._id);
    const add = (ids) => cart.addItem(USER, { itemType: 'PACKAGE', refId: customId(), quantity: 1, selectedServiceIds: ids });

    it('adds a custom package with only the picked services at the flat price', async () => {
      const result = await add([S1, S3]);
      const line = result.items[0];
      expect(line.selectedServices.map((s) => s.name)).toEqual(['Svc 1', 'Svc 3']);
      expect(line.packageMeta).toMatchObject({ packageType: 'CUSTOM', selectCount: 2 });
      expect(line.snapshot.unitPrice).toBe(999);
    });

    it('rejects the wrong number of services', async () => {
      await expect(add([S1])).rejects.toMatchObject({ code: 'CART_INVALID_SELECTION' });
      await expect(add([S1, S2, S3])).rejects.toMatchObject({ code: 'CART_INVALID_SELECTION' });
    });

    it('still adds a FIXED package whole, no selection needed', async () => {
      const result = await cart.addItem(USER, { itemType: 'PACKAGE', refId: String(created[0]._id), quantity: 1 });
      expect(result.items[0].selectedServices).toHaveLength(3);
      expect(result.items[0].packageMeta.packageType).toBe('FIXED');
    });
  });

  it('updates a custom package count and re-validates; soft delete hides it from the public list', async () => {
    const id = String(created[1]._id);
    const updated = await packages.update(id, { selectCount: 3 });
    expect(updated.selectCount).toBe(3);
    expect(updated.maxSelectCount).toBe(3);
    await expect(packages.update(id, { selectCount: 9 })).rejects.toMatchObject({ statusCode: 400 });

    await packages.delete(id);
    const left = (await packages.listPublic({ type: 'CUSTOM' })).filter((p) => p.slug.startsWith(RUN));
    expect(left).toHaveLength(0);
  });
});
