import { AppError, HttpStatus, ErrorCodes } from '@getready/errors';
import { EVENT_TYPES } from '@getready/rabbitmq';
import { StorageService } from '@getready/storage';

export { StorageService };

// Service gallery limits (kept in step with serviceUpload in catalog.routes.js).
const MAX_IMAGES = 6;
const MAX_VIDEOS = 2;

// Case-insensitive name/slug match for admin list search (input is regex-escaped)
function applySearch(filter, search, fields = ['name', 'slug']) {
  const term = String(search || '').trim();
  if (!term) return;
  const regex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  filter.$or = fields.map((f) => ({ [f]: regex }));
}

export class CategoryService {
  constructor(categoryRepo, storageService, eventPublisher = null) {
    this.categoryRepo = categoryRepo;
    this.storageService = storageService;
    this.eventPublisher = eventPublisher;
  }

  async listPublic() {
    return this.categoryRepo.findActive();
  }

  async getPublicBySlug(slug) {
    const cat = await this.categoryRepo.findActiveBySlug(slug);
    if (!cat) throw new AppError('Category not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return cat;
  }

  async list(query = {}) {
    const page = parseInt(query.page || '1', 10);
    const limit = Math.min(parseInt(query.limit || '10', 10), 100);
    const skip = (page - 1) * limit;
    const filter = {};
    if (query.isActive !== undefined) filter.isActive = query.isActive === 'true' || query.isActive === true;
    if (query.deleted === 'true') filter.deletedAt = { $ne: null };
    else filter.deletedAt = null;
    applySearch(filter, query.search);

    const sort = query.sort === '-createdAt' ? { createdAt: -1 } : undefined;
    const { items, total } = await this.categoryRepo.findAndCount(filter, { skip, limit, sort });
    return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  async getById(id) {
    const cat = await this.categoryRepo.findById(id);
    if (!cat) throw new AppError('Category not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return cat;
  }

  async create(data, file = null) {
    const slug = String(data.slug || data.name || '').trim().toLowerCase().replace(/\s+/g, '-');
    const existing = await this.categoryRepo.findBySlug(slug);
    if (existing) throw new AppError('Category slug already exists', HttpStatus.CONFLICT, ErrorCodes.CONFLICT);

    let image = { url: null, publicId: null };
    if (file) {
      const up = await this.storageService.upload(file, 'categories');
      image = { url: up.url, publicId: up.key };
    }

    const cat = await this.categoryRepo.create({ ...data, slug, image });
    if (this.eventPublisher) {
      this.eventPublisher.publish('category.created', EVENT_TYPES.CATEGORY_CREATED, {
        categoryId: cat._id.toString(),
        name: cat.name,
        slug: cat.slug,
      }).catch(() => {});
    }
    return cat;
  }

  async update(id, data, file = null) {
    const payload = { ...data };
    if (file) {
      const up = await this.storageService.upload(file, 'categories');
      payload.image = { url: up.url, publicId: up.key };
    }
    const updated = await this.categoryRepo.updateById(id, payload);
    if (!updated) throw new AppError('Category not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    if (this.eventPublisher) {
      this.eventPublisher.publish('category.updated', EVENT_TYPES.CATEGORY_UPDATED, {
        categoryId: id,
        name: updated.name,
      }).catch(() => {});
    }
    return updated;
  }

  async remove(id) {
    await this.categoryRepo.deleteById(id);
    return true;
  }

  async restore(id) {
    return this.categoryRepo.restoreById(id);
  }

  async setStatus(id, isActive) {
    return this.categoryRepo.updateById(id, { isActive });
  }

  async reorder(items = []) {
    for (const item of items) {
      if (item.id && item.displayOrder !== undefined) {
        await this.categoryRepo.updateById(item.id, { displayOrder: item.displayOrder });
      }
    }
    return { reordered: true };
  }

  async bulkSetStatus(ids = [], isActive = true) {
    for (const id of ids) {
      await this.categoryRepo.updateById(id, { isActive });
    }
    return { updated: true };
  }

  async bulkDelete(ids = []) {
    for (const id of ids) {
      await this.categoryRepo.deleteById(id);
    }
    return { deleted: true };
  }

  async getAdminStats() {
    return this.categoryRepo.getAdminStats();
  }
}

export class CatalogItemService {
  constructor(serviceRepo, changeRequestRepo, categoryRepo, storageService, eventPublisher = null) {
    this.serviceRepo = serviceRepo;
    this.changeRequestRepo = changeRequestRepo;
    this.categoryRepo = categoryRepo;
    this.storageService = storageService;
    this.eventPublisher = eventPublisher;
  }

  async listPublic() {
    return this.serviceRepo.findActive();
  }

  async listPublicByCategory(categoryId) {
    return this.serviceRepo.findActiveByCategory(categoryId);
  }

  async getPublicBySlug(slug) {
    const service = await this.serviceRepo.findActiveBySlug(slug);
    if (!service) throw new AppError('Service not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return service;
  }

  async list(query = {}) {
    const page = parseInt(query.page || '1', 10);
    const limit = Math.min(parseInt(query.limit || '10', 10), 100);
    const skip = (page - 1) * limit;
    const filter = { deletedAt: null };
    if (query.categoryId) filter.categoryId = query.categoryId;
    if (query.status) filter.status = query.status;
    applySearch(filter, query.search);

    const { items, total } = await this.serviceRepo.findAndCount(filter, { skip, limit });
    return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  async getById(id) {
    const service = await this.serviceRepo.findById(id);
    if (!service) throw new AppError('Service not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return service;
  }

  // Uploads every file of a multer field; returns [{url, publicId}].
  async uploadMany(fileList = [], folder = 'services') {
    const out = [];
    for (const f of fileList) {
      const up = await this.storageService.upload(f, folder);
      if (up?.url) out.push({ url: up.url, publicId: up.key });
    }
    return out;
  }

  async create(data, files = {}) {
    const slug = String(data.slug || data.name || '').trim().toLowerCase().replace(/\s+/g, '-');
    let thumbnail = { url: null, publicId: null };
    if (files.thumbnail && files.thumbnail[0]) {
      const up = await this.storageService.upload(files.thumbnail[0], 'services');
      thumbnail = { url: up.url, publicId: up.key };
    }
    const images = await this.uploadMany(files.images, 'services');
    const videos = await this.uploadMany(files.videos, 'services/videos');
    // No explicit thumbnail → first gallery image doubles as the cover.
    if (!thumbnail.url && images[0]) thumbnail = images[0];

    try {
      const service = await this.serviceRepo.create({ ...data, slug, thumbnail, images, videos });
      if (this.eventPublisher) {
        this.eventPublisher.publish('service.created', EVENT_TYPES.SERVICE_CREATED, {
          serviceId: service._id.toString(),
          name: service.name,
          price: service.price,
          categoryId: service.categoryId.toString(),
        }).catch(() => {});
      }
      return service;
    } catch (err) {
      if (err.code === 11000) {
        throw new ConflictError('Service with this name or slug already exists');
      }
      throw err;
    }
  }

  /**
   * Builds the media part of an update: drops `removeMedia` URLs, appends new uploads
   * (images capped at MAX_IMAGES, videos at MAX_VIDEOS) and refreshes the cover.
   */
  async mergeMedia(existing, data, files = {}) {
    const { removeMedia, ...rest } = data;
    const payload = { ...rest };
    const removed = new Set([].concat(removeMedia || []).map(String));
    const hasNewMedia = files.thumbnail?.[0] || files.images?.length || files.videos?.length;
    if (!hasNewMedia && !removed.size) return payload;

    const keep = (list = []) => list.filter((m) => m?.url && !removed.has(m.url));
    const images = [...keep(existing?.images), ...(await this.uploadMany(files.images, 'services'))].slice(0, MAX_IMAGES);
    const videos = [...keep(existing?.videos), ...(await this.uploadMany(files.videos, 'services/videos'))].slice(0, MAX_VIDEOS);
    payload.images = images;
    payload.videos = videos;

    if (files.thumbnail?.[0]) {
      const up = await this.storageService.upload(files.thumbnail[0], 'services');
      payload.thumbnail = { url: up.url, publicId: up.key };
    } else if (!existing?.thumbnail?.url || removed.has(existing.thumbnail.url)) {
      payload.thumbnail = images[0] || { url: null, publicId: null };
    }
    return payload;
  }

  async update(id, data, files = {}) {
    const existing = await this.serviceRepo.findById(id);
    if (!existing) throw new AppError('Service not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    const payload = await this.mergeMedia(existing, data, files);
    const updated = await this.serviceRepo.updateById(id, payload);
    if (!updated) throw new AppError('Service not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    if (this.eventPublisher) {
      this.eventPublisher.publish('service.updated', EVENT_TYPES.SERVICE_UPDATED, {
        serviceId: id,
        name: updated.name,
        price: updated.price,
      }).catch(() => {});
    }
    return updated;
  }

  async remove(id) {
    await this.serviceRepo.deleteById(id);
    if (this.eventPublisher) {
      this.eventPublisher.publish('service.deleted', EVENT_TYPES.SERVICE_DELETED, {
        serviceId: id,
      }).catch(() => {});
    }
    return true;
  }

  async restore(id) {
    return this.serviceRepo.restoreById(id);
  }

  async setStatus(id, isActive) {
    return this.serviceRepo.updateById(id, { isActive });
  }

  async approveCreate(id) {
    return this.serviceRepo.updateById(id, { status: 'APPROVED' });
  }

  // ── Beautician-owned services ("My Services") ───────────────────────────────
  // Every method is scoped to createdByBeauticianId === the caller's auth userId.

  async createMine(userId, data, files = {}) {
    // Partner submissions always start in admin review, whatever the client sends.
    const { status, isActive, rejectionReason, ...rest } = data;
    return this.create(
      {
        ...rest,
        status: 'PENDING_APPROVAL',
        isActive: true,
        createdByBeauticianId: String(userId),
        isBeauticianCreated: true,
      },
      files,
    );
  }

  async listMine(userId, query = {}) {
    const page = Math.max(1, parseInt(query.page || '1', 10));
    const limit = Math.min(Math.max(1, parseInt(query.limit || '50', 10)), 100);
    const filter = { deletedAt: null, createdByBeauticianId: String(userId) };
    const statusMap = { pending: 'PENDING_APPROVAL', approved: 'APPROVED', rejected: 'REJECTED' };
    const status = statusMap[String(query.status || '').toLowerCase()] || (query.status !== 'all' ? query.status : null);
    if (status && ['PENDING_APPROVAL', 'APPROVED', 'REJECTED'].includes(status)) filter.status = status;
    applySearch(filter, query.search);

    const { items, total } = await this.serviceRepo.findAndCount(filter, { skip: (page - 1) * limit, limit });
    // Surface any open change request so the app can show "Changes under review".
    const ids = items.map((s) => s._id);
    const { items: openCrs } = ids.length
      ? await this.changeRequestRepo.findAndCount({ serviceId: { $in: ids }, status: 'PENDING' }, { limit: ids.length })
      : { items: [] };
    const pendingFor = new Set(openCrs.map((cr) => String(cr.serviceId?._id || cr.serviceId)));
    return {
      items: items.map((s) => ({ ...s, id: String(s._id), hasPendingChanges: pendingFor.has(String(s._id)) })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async getMine(userId, id) {
    const service = await this.serviceRepo.findById(id);
    if (!service || service.createdByBeauticianId !== String(userId)) {
      throw new AppError('Service not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    }
    return service;
  }

  /**
   * Edits to a live (APPROVED) service go to admin as a change request so customers keep
   * seeing the approved version; a pending/rejected submission is edited in place and
   * re-queued for review.
   */
  async updateMine(userId, id, data, files = {}) {
    const existing = await this.getMine(userId, id);
    const { status, isActive, rejectionReason, createdByBeauticianId, isBeauticianCreated, ...rest } = data;
    const changes = await this.mergeMedia(existing, rest, files);
    if (!Object.keys(changes).length) return existing;

    if (existing.status === 'APPROVED') {
      await this.changeRequestRepo.create({ serviceId: existing._id, requestedBy: String(userId), changes });
      const fresh = existing.toJSON();
      return { ...fresh, hasPendingChanges: true };
    }
    return this.serviceRepo.updateById(id, { ...changes, status: 'PENDING_APPROVAL', rejectionReason: null });
  }

  async setMineActive(userId, id, isActive) {
    await this.getMine(userId, id);
    return this.serviceRepo.updateById(id, { isActive: Boolean(isActive) });
  }

  async removeMine(userId, id) {
    await this.getMine(userId, id);
    return this.remove(id);
  }

  async rejectCreate(id, rejectionReason = '') {
    return this.serviceRepo.updateById(id, { status: 'REJECTED', rejectionReason });
  }

  // Change Requests
  async listChangeRequests(query = {}) {
    const page = parseInt(query.page || '1', 10);
    const limit = Math.min(parseInt(query.limit || '10', 10), 100);
    const skip = (page - 1) * limit;
    const filter = {};
    if (query.status) filter.status = query.status;
    const { items, total } = await this.changeRequestRepo.findAndCount(filter, { skip, limit });
    return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  async getChangeRequestById(id) {
    const cr = await this.changeRequestRepo.findById(id);
    if (!cr) throw new AppError('Change request not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return cr;
  }

  async approveChangeRequest(id, adminUserId = null) {
    const cr = await this.getChangeRequestById(id);
    await this.serviceRepo.updateById(cr.serviceId._id, cr.changes);
    return this.changeRequestRepo.updateStatus(id, 'APPROVED', { reviewedBy: adminUserId, reviewedAt: new Date() });
  }

  async rejectChangeRequest(id, rejectionReason = '', adminUserId = null) {
    return this.changeRequestRepo.updateStatus(id, 'REJECTED', {
      rejectionReason,
      reviewedBy: adminUserId,
      reviewedAt: new Date(),
    });
  }

  async getAdminStats(query = {}) {
    return this.serviceRepo.getAdminStats(query);
  }
}

/**
 * FIXED: every listed service is included and mandatory (select all).
 * CUSTOM: listed services are choices; the customer picks exactly `selectCount` of them.
 */
function normalizePackageType(data = {}) {
  const type = data.packageType === 'CUSTOM' ? 'CUSTOM' : 'FIXED';
  const items = Array.isArray(data.items) ? data.items : [];
  if (type === 'CUSTOM') {
    const count = Number(data.selectCount);
    if (!Number.isInteger(count) || count < 1) {
      throw new AppError('Custom packages need the number of services a customer can choose', HttpStatus.BAD_REQUEST, ErrorCodes.VALIDATION_ERROR);
    }
    if (items.length && count > items.length) {
      throw new AppError(
        `Customers must choose ${count} services but only ${items.length} are listed — add more services or lower the count`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    return {
      ...data,
      packageType: 'CUSTOM',
      selectCount: count,
      minSelectCount: count,
      maxSelectCount: count,
      items: items.map((i) => ({ ...i, isMandatory: false, isDefaultSelected: false })),
    };
  }
  const n = Math.max(1, items.length);
  return {
    ...data,
    packageType: 'FIXED',
    selectCount: null,
    minSelectCount: n,
    maxSelectCount: n,
    items: items.map((i) => ({ ...i, isMandatory: true, isDefaultSelected: true })),
  };
}

const pickTypeFields = (d) => ({
  packageType: d.packageType,
  selectCount: d.selectCount,
  minSelectCount: d.minSelectCount,
  maxSelectCount: d.maxSelectCount,
  items: d.items,
});

export class PackageService {
  constructor(packageRepo, storageService, eventPublisher = null) {
    this.packageRepo = packageRepo;
    this.storageService = storageService;
    this.eventPublisher = eventPublisher;
  }

  async getAdminStats() {
    return this.packageRepo.getAdminStats();
  }

  // ?type=CUSTOM → build-your-own packages; ?type=FIXED → regular packages; omitted → all.
  async listPublic(query = {}) {
    const type = ['CUSTOM', 'FIXED'].includes(String(query.type || '').toUpperCase())
      ? String(query.type).toUpperCase()
      : undefined;
    if (query.categoryId) return this.packageRepo.findPublicByCategory(query.categoryId, type);
    return this.packageRepo.findPublic(type);
  }

  async getPublicBySlug(slug) {
    const pkg = await this.packageRepo.findPublicBySlug(slug);
    if (!pkg) throw new AppError('Package not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return pkg;
  }

  async getPublicById(id) {
    const pkg = await this.packageRepo.findPublicById(id);
    if (!pkg) throw new AppError('Package not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return pkg;
  }

  async listAdmin(query = {}) {
    const page = parseInt(query.page || '1', 10);
    const limit = Math.min(parseInt(query.limit || '10', 10), 100);
    const skip = (page - 1) * limit;
    const filter = { deletedAt: null };
    const type = String(query.type || '').toUpperCase();
    if (type === 'CUSTOM') filter.packageType = 'CUSTOM';
    if (type === 'FIXED') filter.packageType = { $ne: 'CUSTOM' };
    applySearch(filter, query.search);
    const { items, total } = await this.packageRepo.findAndCount(filter, { skip, limit });
    return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  async create(data, files = {}) {
    const slug = String(data.slug || data.name || '').trim().toLowerCase().replace(/\s+/g, '-');
    // An image already uploaded by the admin form arrives as thumbnail.url.
    let thumbnail = data.thumbnail?.url ? { url: data.thumbnail.url, publicId: data.thumbnail.publicId || null } : { url: null, publicId: null };
    if (files.thumbnail && files.thumbnail[0]) {
      const up = await this.storageService.upload(files.thumbnail[0], 'packages');
      thumbnail = { url: up.url, publicId: up.key };
    }
    const pkg = await this.packageRepo.create({ ...normalizePackageType(data), slug, thumbnail });
    if (this.eventPublisher) {
      this.eventPublisher.publish('package.created', EVENT_TYPES.PACKAGE_CREATED, {
        packageId: pkg._id.toString(),
        name: pkg.name,
        price: pkg.price,
      }).catch(() => {});
    }
    return pkg;
  }

  async update(id, data, files = {}) {
    let payload = { ...data };
    if (files.thumbnail && files.thumbnail[0]) {
      const up = await this.storageService.upload(files.thumbnail[0], 'packages');
      payload.thumbnail = { url: up.url, publicId: up.key };
    }
    // Type rules need the full picture (type + items + count), so merge with what is stored.
    if (payload.packageType !== undefined || payload.items !== undefined || payload.selectCount !== undefined) {
      const current = await this.packageRepo.findById(id);
      if (!current) throw new AppError('Package not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
      const merged = normalizePackageType({
        packageType: current.packageType,
        selectCount: current.selectCount,
        items: current.items?.map((i) => (typeof i.toObject === 'function' ? i.toObject() : i)),
        ...payload,
      });
      payload = { ...payload, ...pickTypeFields(merged) };
    }
    const updated = await this.packageRepo.updateById(id, payload);
    if (!updated) throw new AppError('Package not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return updated;
  }

  async approve(id) {
    return this.packageRepo.updateById(id, { status: 'APPROVED' });
  }

  async reject(id, rejectionReason = '') {
    return this.packageRepo.updateById(id, { status: 'REJECTED', rejectionReason });
  }

  async delete(id) {
    await this.packageRepo.deleteById(id);
    return true;
  }

  // ── Beautician-owned packages (scoped to createdByBeauticianId) ─────────────
  // Fields a partner may set; status/approval/attribution are always server-controlled.
  static PARTNER_FIELDS = [
    'name', 'categoryId', 'description', 'price', 'originalPrice', 'discountedPrice',
    'durationMinMinutes', 'durationMaxMinutes', 'items', 'badges', 'selectionNotice',
  ];

  pickPartnerFields(data = {}) {
    const out = {};
    for (const k of PackageService.PARTNER_FIELDS) if (data[k] !== undefined && data[k] !== '') out[k] = data[k];
    if (typeof out.items === 'string') {
      try { out.items = JSON.parse(out.items); } catch { delete out.items; }
    }
    return out;
  }

  async createMine(userId, data, files = {}) {
    return this.create(
      { ...this.pickPartnerFields(data), status: 'PENDING_APPROVAL', isActive: true, createdByBeauticianId: String(userId), isBeauticianCreated: true },
      files,
    );
  }

  async listMine(userId, query = {}) {
    const page = Math.max(1, parseInt(query.page || '1', 10));
    const limit = Math.min(Math.max(1, parseInt(query.limit || '50', 10)), 100);
    const filter = { deletedAt: null, createdByBeauticianId: String(userId) };
    applySearch(filter, query.search);
    const { items, total } = await this.packageRepo.findAndCount(filter, { skip: (page - 1) * limit, limit });
    return {
      items: items.map((p) => ({ ...p, id: String(p._id) })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async getMine(userId, id) {
    const pkg = await this.packageRepo.findById(id);
    if (!pkg || pkg.createdByBeauticianId !== String(userId)) {
      throw new AppError('Package not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    }
    return pkg;
  }

  /** Any partner edit re-queues the package for admin review (no change-request flow for packages). */
  async updateMine(userId, id, data, files = {}) {
    await this.getMine(userId, id);
    return this.update(id, { ...this.pickPartnerFields(data), status: 'PENDING_APPROVAL', rejectionReason: null }, files);
  }

  async removeMine(userId, id) {
    await this.getMine(userId, id);
    return this.delete(id);
  }
}

export class FilterService {
  constructor(filterRepo) {
    this.filterRepo = filterRepo;
  }

  async listPublic() {
    const filters = await this.filterRepo.findActive();
    const result = await Promise.all(
      filters.map(async (f) => ({
        ...f,
        values: await this.filterRepo.findValuesByFilterId(f._id),
      })),
    );
    return result;
  }

  async list() {
    return this.filterRepo.findActive();
  }

  async getById(id) {
    const filter = await this.filterRepo.findById(id);
    if (!filter) throw new AppError('Filter not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return filter;
  }

  async create(data) {
    const slug = String(data.slug || data.name || '').trim().toLowerCase().replace(/\s+/g, '-');
    return this.filterRepo.create({ ...data, slug });
  }

  async update(id, data) {
    const updated = await this.filterRepo.updateById(id, data);
    if (!updated) throw new AppError('Filter not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return updated;
  }

  async remove(id) {
    await this.filterRepo.deleteById(id);
    return true;
  }

  async restore(id) {
    return this.filterRepo.restoreById(id);
  }

  // Values
  async listValues(filterId) {
    return this.filterRepo.findValuesByFilterId(filterId);
  }

  async createValue(filterId, data) {
    return this.filterRepo.createValue({ ...data, filterId });
  }

  async updateValue(valueId, data) {
    const updated = await this.filterRepo.updateValueById(valueId, data);
    if (!updated) throw new AppError('Filter value not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return updated;
  }

  async removeValue(valueId) {
    await this.filterRepo.deleteValueById(valueId);
    return true;
  }

  async getAdminStats() {
    return this.filterRepo.getAdminStats();
  }
}

export class HygieneKitService {
  constructor(hygieneKitRepo, storageService, eventPublisher = null) {
    this.hygieneKitRepo = hygieneKitRepo;
    this.storageService = storageService;
    this.eventPublisher = eventPublisher;
  }

  async getDefaultKit() {
    return this.hygieneKitRepo.findDefault();
  }

  async getActiveKits() {
    return this.hygieneKitRepo.findActive();
  }

  async getById(id) {
    const kit = await this.hygieneKitRepo.findById(id);
    if (!kit) throw new AppError('Hygiene kit not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return kit;
  }

  async list(query = {}) {
    const page = parseInt(query.page || '1', 10);
    const limit = Math.min(parseInt(query.limit || '10', 10), 100);
    const skip = (page - 1) * limit;
    const filter = { deletedAt: null };
    const { items, total } = await this.hygieneKitRepo.findAndCount(filter, { skip, limit });
    return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  async create(data, file = null) {
    let thumbnail = { url: null, publicId: null };
    if (file) {
      const up = await this.storageService.upload(file, 'hygiene-kits');
      thumbnail = { url: up.url, publicId: up.key };
    }
    const kit = await this.hygieneKitRepo.create({ ...data, thumbnail });
    if (this.eventPublisher) {
      this.eventPublisher.publish('hygiene_kit.updated', EVENT_TYPES.HYGIENE_KIT_UPDATED, {
        kitId: kit._id.toString(),
        title: kit.title,
        price: kit.price,
      }).catch(() => {});
    }
    return kit;
  }

  async update(id, data, file = null) {
    const payload = { ...data };
    if (file) {
      const up = await this.storageService.upload(file, 'hygiene-kits');
      payload.thumbnail = { url: up.url, publicId: up.key };
    }
    const updated = await this.hygieneKitRepo.updateById(id, payload);
    if (!updated) throw new AppError('Hygiene kit not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return updated;
  }

  async setDefault(id) {
    return this.hygieneKitRepo.setDefault(id);
  }

  async remove(id) {
    await this.hygieneKitRepo.deleteById(id);
    return true;
  }

  async restore(id) {
    return this.hygieneKitRepo.restoreById(id);
  }

  async getAdminStats() {
    return this.hygieneKitRepo.getAdminStats();
  }
}

export { CouponService } from './coupon.service.js';
