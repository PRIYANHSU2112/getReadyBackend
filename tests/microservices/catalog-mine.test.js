import { describe, it, expect, beforeEach } from '@jest/globals';
import { CatalogItemService, PackageService } from '../../services/catalog-service/src/services/catalog.services.js';
import { resolveAccess, ACCESS } from '../../services/api-gateway/src/middleware/accessPolicy.js';

// Minimal in-memory stand-ins for the Mongo repositories used by the services.
const doc = (o) => ({ ...o, toJSON: () => ({ ...o, id: String(o._id) }) });

function makeServiceRepo(seed = []) {
  const rows = new Map(seed.map((s) => [String(s._id), { deletedAt: null, ...s }]));
  let n = 100;
  return {
    rows,
    async create(data) {
      const _id = `svc${(n += 1)}`;
      rows.set(_id, { _id, deletedAt: null, ...data });
      return doc(rows.get(_id));
    },
    async findById(id) {
      const r = rows.get(String(id));
      return r && !r.deletedAt ? doc(r) : null;
    },
    async updateById(id, data) {
      const r = rows.get(String(id));
      if (!r || r.deletedAt) return null;
      Object.assign(r, data);
      return doc(r);
    },
    async deleteById(id) {
      const r = rows.get(String(id));
      if (r) Object.assign(r, { deletedAt: new Date(), isActive: false });
      return r;
    },
    async findAndCount(filter, { skip = 0, limit = 10 } = {}) {
      const items = [...rows.values()].filter(
        (r) =>
          r.deletedAt === filter.deletedAt &&
          (!filter.createdByBeauticianId || r.createdByBeauticianId === filter.createdByBeauticianId) &&
          (!filter.status || r.status === filter.status),
      );
      return { items: items.slice(skip, skip + limit), total: items.length };
    },
  };
}

function makeChangeRequestRepo() {
  const rows = [];
  return {
    rows,
    async create(data) {
      rows.push({ status: 'PENDING', ...data });
      return data;
    },
    async findAndCount(filter) {
      const ids = new Set((filter.serviceId?.$in || []).map(String));
      const items = rows.filter((r) => r.status === filter.status && ids.has(String(r.serviceId)));
      return { items, total: items.length };
    },
  };
}

const storage = {
  uploads: 0,
  async upload(file) {
    this.uploads += 1;
    return { url: `https://cdn.test/${file.originalname}`, key: `k/${file.originalname}` };
  },
};
const file = (name, mimetype = 'image/jpeg') => ({ originalname: name, mimetype, buffer: Buffer.from('x') });

describe('Catalog: beautician-owned services ("My Services")', () => {
  let repo;
  let crRepo;
  let svc;

  beforeEach(() => {
    repo = makeServiceRepo([
      { _id: 'mine1', name: 'My Facial', status: 'APPROVED', createdByBeauticianId: 'u1', images: [{ url: 'https://cdn.test/a.jpg' }] },
      { _id: 'other1', name: 'Their Facial', status: 'APPROVED', createdByBeauticianId: 'u2' },
      { _id: 'admin1', name: 'Catalog Facial', status: 'APPROVED', createdByBeauticianId: null },
    ]);
    crRepo = makeChangeRequestRepo();
    svc = new CatalogItemService(repo, crRepo, null, storage, null);
  });

  it('createMine forces attribution + review status and stores images and videos', async () => {
    const created = await svc.createMine(
      'u1',
      { name: 'Bridal', categoryId: 'c1', price: 999, status: 'APPROVED', isActive: false },
      { images: [file('p1.jpg'), file('p2.jpg')], videos: [file('v1.mp4', 'video/mp4')] },
    );
    const row = repo.rows.get(created._id);
    expect(row.status).toBe('PENDING_APPROVAL');
    expect(row.createdByBeauticianId).toBe('u1');
    expect(row.isBeauticianCreated).toBe(true);
    expect(row.images).toHaveLength(2);
    expect(row.videos).toHaveLength(1);
    expect(row.thumbnail.url).toBe('https://cdn.test/p1.jpg'); // first image becomes the cover
  });

  it('listMine returns only the caller\'s services', async () => {
    const { items, meta } = await svc.listMine('u1', { status: 'all' });
    expect(items.map((s) => s.id)).toEqual(['mine1']);
    expect(meta.total).toBe(1);
  });

  it('getMine / updateMine / removeMine reject another beautician\'s service', async () => {
    await expect(svc.getMine('u1', 'other1')).rejects.toMatchObject({ statusCode: 404 });
    await expect(svc.updateMine('u1', 'other1', { name: 'x' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(svc.removeMine('u1', 'admin1')).rejects.toMatchObject({ statusCode: 404 });
    expect(repo.rows.get('admin1').deletedAt).toBeNull();
  });

  it('editing a live service creates a change request and leaves the live copy untouched', async () => {
    const result = await svc.updateMine('u1', 'mine1', { name: 'Gold Facial', status: 'APPROVED' });
    expect(result.hasPendingChanges).toBe(true);
    expect(repo.rows.get('mine1').name).toBe('My Facial');
    expect(crRepo.rows).toHaveLength(1);
    expect(crRepo.rows[0].changes).toEqual({ name: 'Gold Facial' }); // status stripped
    const { items } = await svc.listMine('u1', {});
    expect(items[0].hasPendingChanges).toBe(true);
  });

  it('editing a pending/rejected service updates in place and re-queues review', async () => {
    repo.rows.get('mine1').status = 'REJECTED';
    await svc.updateMine('u1', 'mine1', { price: 500 }, { images: [file('p3.jpg')] });
    const row = repo.rows.get('mine1');
    expect(row.price).toBe(500);
    expect(row.status).toBe('PENDING_APPROVAL');
    expect(row.images.map((m) => m.url)).toEqual(['https://cdn.test/a.jpg', 'https://cdn.test/p3.jpg']);
  });

  it('removeMedia drops existing gallery items', async () => {
    repo.rows.get('mine1').status = 'PENDING_APPROVAL';
    await svc.updateMine('u1', 'mine1', { removeMedia: 'https://cdn.test/a.jpg' });
    expect(repo.rows.get('mine1').images).toEqual([]);
  });

  it('setMineActive toggles only the caller\'s service', async () => {
    await svc.setMineActive('u1', 'mine1', false);
    expect(repo.rows.get('mine1').isActive).toBe(false);
    await expect(svc.setMineActive('u1', 'other1', false)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('Catalog: beautician-owned packages', () => {
  it('updateMine whitelists fields, re-queues review and enforces ownership', async () => {
    const rows = new Map([
      ['p1', { _id: 'p1', name: 'Glow Pack', status: 'APPROVED', createdByBeauticianId: 'u1', deletedAt: null }],
      ['p2', { _id: 'p2', name: 'Other Pack', status: 'APPROVED', createdByBeauticianId: 'u2', deletedAt: null }],
    ]);
    const packageRepo = {
      async findById(id) { return rows.get(id) ?? null; },
      async updateById(id, data) { Object.assign(rows.get(id), data); return rows.get(id); },
      async deleteById(id) { rows.get(id).deletedAt = new Date(); },
    };
    const pkgService = new PackageService(packageRepo, storage, null);

    await pkgService.updateMine('u1', 'p1', { name: 'Glow Pack+', status: 'APPROVED', createdByBeauticianId: 'u9' });
    expect(rows.get('p1')).toMatchObject({ name: 'Glow Pack+', status: 'PENDING_APPROVAL', createdByBeauticianId: 'u1' });

    await expect(pkgService.updateMine('u1', 'p2', { name: 'hijack' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(pkgService.removeMine('u1', 'p2')).rejects.toMatchObject({ statusCode: 404 });
    expect(rows.get('p2').name).toBe('Other Pack');
  });
});

describe('Gateway access for "mine" catalog routes', () => {
  it.each([
    ['GET', '/api/v1/services/mine'],
    ['PATCH', '/api/v1/services/mine/abc'],
    ['PATCH', '/api/v1/services/mine/abc/status'],
    ['DELETE', '/api/v1/services/mine/abc'],
    ['GET', '/api/v1/packages/mine'],
    ['DELETE', '/api/v1/packages/mine/abc'],
  ])('%s %s is open to catalog editors (beauticians), not admin-only', (method, path) => {
    expect(resolveAccess(method, path)).toBe(ACCESS.CATALOG_EDITOR);
  });

  it('keeps generic service delete admin-only', () => {
    expect(resolveAccess('DELETE', '/api/v1/services/abc')).toBe(ACCESS.ADMIN);
  });

  it('keeps company policies public for the apps\' Terms & Conditions screens', () => {
    expect(resolveAccess('GET', '/api/v1/company/policies/terms')).toBe(ACCESS.PUBLIC);
  });
});
