import { ApiResponse, HttpStatus, AppError, ErrorCodes } from '@getready/errors';

// Identity comes from the gateway-verified headers, never the request body.
const callerId = (req) => {
  const id = req.headers['x-user-id'] || req.user?.id;
  if (!id) throw new AppError('Authentication required', HttpStatus.UNAUTHORIZED, ErrorCodes.UNAUTHORIZED);
  return String(id);
};
const isBeautician = (req) => String(req.headers['x-user-role'] || req.user?.role || '').toLowerCase() === 'beautician';

export class CategoryController {
  constructor(categoryService) {
    this.categoryService = categoryService;
  }

  listPublic = async (_req, res) => {
    const items = await this.categoryService.listPublic();
    return ApiResponse.success(res, items, 'Categories fetched successfully');
  };

  getPublicBySlug = async (req, res) => {
    const item = await this.categoryService.getPublicBySlug(req.params.slug);
    return ApiResponse.success(res, item, 'Category fetched successfully');
  };

  list = async (req, res) => {
    const result = await this.categoryService.list(req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Categories fetched successfully');
  };

  getAdminStats = async (_req, res) => {
    const stats = await this.categoryService.getAdminStats();
    return ApiResponse.success(res, stats, 'Category stats retrieved successfully');
  };

  getById = async (req, res) => {
    const item = await this.categoryService.getById(req.params.id);
    return ApiResponse.success(res, item, 'Category fetched successfully');
  };

  create = async (req, res) => {
    const item = await this.categoryService.create(req.body, req.file);
    return ApiResponse.created(res, item, 'Category created successfully');
  };

  update = async (req, res) => {
    const item = await this.categoryService.update(req.params.id, req.body, req.file);
    return ApiResponse.success(res, item, 'Category updated successfully');
  };

  remove = async (req, res) => {
    await this.categoryService.remove(req.params.id);
    return ApiResponse.success(res, { id: req.params.id }, 'Category deleted successfully');
  };

  restore = async (req, res) => {
    const item = await this.categoryService.restore(req.params.id);
    return ApiResponse.success(res, item, 'Category restored successfully');
  };

  setStatus = async (req, res) => {
    const item = await this.categoryService.setStatus(req.params.id, req.body.isActive);
    return ApiResponse.success(res, item, 'Category status updated successfully');
  };

  reorder = async (req, res) => {
    const result = await this.categoryService.reorder(req.body.items || []);
    return ApiResponse.success(res, result, 'Categories reordered successfully');
  };

  bulkSetStatus = async (req, res) => {
    const result = await this.categoryService.bulkSetStatus(req.body.ids || [], req.body.isActive);
    return ApiResponse.success(res, result, 'Categories updated successfully');
  };

  bulkDelete = async (req, res) => {
    const result = await this.categoryService.bulkDelete(req.body.ids || []);
    return ApiResponse.success(res, result, 'Categories deleted successfully');
  };
}

export class ServiceController {
  constructor(catalogItemService) {
    this.catalogItemService = catalogItemService;
  }

  listPublic = async (_req, res) => {
    const items = await this.catalogItemService.listPublic();
    return ApiResponse.success(res, items, 'Services fetched successfully');
  };

  listPublicByCategory = async (req, res) => {
    const items = await this.catalogItemService.listPublicByCategory(req.params.categoryId);
    return ApiResponse.success(res, items, 'Category services fetched successfully');
  };

  getPublicBySlug = async (req, res) => {
    const item = await this.catalogItemService.getPublicBySlug(req.params.slug);
    return ApiResponse.success(res, item, 'Service fetched successfully');
  };

  list = async (req, res) => {
    const result = await this.catalogItemService.list(req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Services fetched successfully');
  };

  getAdminStats = async (req, res) => {
    const stats = await this.catalogItemService.getAdminStats(req.query);
    return ApiResponse.success(res, stats, 'Service stats retrieved successfully');
  };

  getById = async (req, res) => {
    const item = await this.catalogItemService.getById(req.params.id);
    return ApiResponse.success(res, item, 'Service fetched successfully');
  };

  create = async (req, res) => {
    // Beautician submissions are attributed to the caller and forced into admin review.
    if (isBeautician(req)) {
      const item = await this.catalogItemService.createMine(callerId(req), req.body, req.files || {});
      return ApiResponse.created(res, item, 'Service submitted for review');
    }
    const item = await this.catalogItemService.create(req.body, req.files || {});
    return ApiResponse.created(res, item, 'Service created successfully');
  };

  update = async (req, res) => {
    // A beautician may only edit their own service (never status/approval fields).
    if (isBeautician(req)) return this.updateMine(req, res);
    const item = await this.catalogItemService.update(req.params.id, req.body, req.files || {});
    return ApiResponse.success(res, item, 'Service updated successfully');
  };

  // ── Beautician "My Services" (scoped to the verified x-user-id) ──
  listMine = async (req, res) => {
    const result = await this.catalogItemService.listMine(callerId(req), req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Your services fetched successfully');
  };

  getMine = async (req, res) => {
    const item = await this.catalogItemService.getMine(callerId(req), req.params.id);
    return ApiResponse.success(res, item, 'Service fetched successfully');
  };

  updateMine = async (req, res) => {
    const item = await this.catalogItemService.updateMine(callerId(req), req.params.id, req.body, req.files || {});
    const message = item?.hasPendingChanges ? 'Changes submitted for admin review' : 'Service updated and sent for review';
    return ApiResponse.success(res, item, message);
  };

  setMineStatus = async (req, res) => {
    const item = await this.catalogItemService.setMineActive(callerId(req), req.params.id, req.body.isActive);
    return ApiResponse.success(res, item, 'Service status updated successfully');
  };

  removeMine = async (req, res) => {
    await this.catalogItemService.removeMine(callerId(req), req.params.id);
    return ApiResponse.success(res, { id: req.params.id }, 'Service deleted successfully');
  };

  remove = async (req, res) => {
    await this.catalogItemService.remove(req.params.id);
    return ApiResponse.success(res, { id: req.params.id }, 'Service deleted successfully');
  };

  restore = async (req, res) => {
    const item = await this.catalogItemService.restore(req.params.id);
    return ApiResponse.success(res, item, 'Service restored successfully');
  };

  setStatus = async (req, res) => {
    const item = await this.catalogItemService.setStatus(req.params.id, req.body.isActive);
    return ApiResponse.success(res, item, 'Service status updated successfully');
  };

  approveCreate = async (req, res) => {
    const item = await this.catalogItemService.approveCreate(req.params.id);
    return ApiResponse.success(res, item, 'Service approved successfully');
  };

  rejectCreate = async (req, res) => {
    const item = await this.catalogItemService.rejectCreate(req.params.id, req.body.rejectionReason);
    return ApiResponse.success(res, item, 'Service rejected successfully');
  };

  // Change Requests
  listChangeRequests = async (req, res) => {
    const result = await this.catalogItemService.listChangeRequests(req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Change requests fetched successfully');
  };

  getChangeRequestById = async (req, res) => {
    const item = await this.catalogItemService.getChangeRequestById(req.params.id);
    return ApiResponse.success(res, item, 'Change request fetched successfully');
  };

  approveChangeRequest = async (req, res) => {
    const adminId = req.headers['x-user-id'] || req.user?.id;
    const item = await this.catalogItemService.approveChangeRequest(req.params.id, adminId);
    return ApiResponse.success(res, item, 'Change request approved successfully');
  };

  rejectChangeRequest = async (req, res) => {
    const adminId = req.headers['x-user-id'] || req.user?.id;
    const item = await this.catalogItemService.rejectChangeRequest(req.params.id, req.body.rejectionReason, adminId);
    return ApiResponse.success(res, item, 'Change request rejected successfully');
  };
}

export class PackageController {
  constructor(packageService) {
    this.packageService = packageService;
  }

  listPublic = async (req, res) => {
    const items = await this.packageService.listPublic(req.query);
    return ApiResponse.success(res, items, 'Packages fetched successfully');
  };

  getPublicBySlug = async (req, res) => {
    const item = await this.packageService.getPublicBySlug(req.params.slug);
    return ApiResponse.success(res, item, 'Package fetched successfully');
  };

  getPublicById = async (req, res) => {
    const item = await this.packageService.getPublicById(req.params.id);
    return ApiResponse.success(res, item, 'Package fetched successfully');
  };

  listAdmin = async (req, res) => {
    const result = await this.packageService.listAdmin(req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Packages fetched successfully');
  };

  getAdminStats = async (_req, res) => {
    const stats = await this.packageService.getAdminStats();
    return ApiResponse.success(res, stats, 'Package stats retrieved successfully');
  };

  create = async (req, res) => {
    if (isBeautician(req)) {
      const item = await this.packageService.createMine(callerId(req), req.body, req.files || {});
      return ApiResponse.created(res, item, 'Package submitted for review');
    }
    const item = await this.packageService.create(req.body, req.files || {});
    return ApiResponse.created(res, item, 'Package created successfully');
  };

  update = async (req, res) => {
    // This route has no validator, so partner edits must go through the owner-scoped whitelist.
    if (isBeautician(req)) return this.updateMine(req, res);
    const item = await this.packageService.update(req.params.id, req.body, req.files || {});
    return ApiResponse.success(res, item, 'Package updated successfully');
  };

  // ── Beautician "My Packages" ──
  listMine = async (req, res) => {
    const result = await this.packageService.listMine(callerId(req), req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Your packages fetched successfully');
  };

  getMine = async (req, res) => {
    const item = await this.packageService.getMine(callerId(req), req.params.id);
    return ApiResponse.success(res, item, 'Package fetched successfully');
  };

  updateMine = async (req, res) => {
    const item = await this.packageService.updateMine(callerId(req), req.params.id, req.body, req.files || {});
    return ApiResponse.success(res, item, 'Package updated and sent for review');
  };

  removeMine = async (req, res) => {
    await this.packageService.removeMine(callerId(req), req.params.id);
    return ApiResponse.success(res, { id: req.params.id }, 'Package deleted successfully');
  };

  approve = async (req, res) => {
    const item = await this.packageService.approve(req.params.id);
    return ApiResponse.success(res, item, 'Package approved successfully');
  };

  reject = async (req, res) => {
    const item = await this.packageService.reject(req.params.id, req.body.rejectionReason);
    return ApiResponse.success(res, item, 'Package rejected successfully');
  };

  delete = async (req, res) => {
    await this.packageService.delete(req.params.id);
    return ApiResponse.success(res, { id: req.params.id }, 'Package deleted successfully');
  };
}

export class FilterController {
  constructor(filterService) {
    this.filterService = filterService;
  }

  listPublic = async (_req, res) => {
    const items = await this.filterService.listPublic();
    return ApiResponse.success(res, items, 'Public filters fetched successfully');
  };

  list = async (_req, res) => {
    const items = await this.filterService.list();
    return ApiResponse.success(res, items, 'Filters fetched successfully');
  };

  getById = async (req, res) => {
    const item = await this.filterService.getById(req.params.id);
    return ApiResponse.success(res, item, 'Filter fetched successfully');
  };

  create = async (req, res) => {
    const item = await this.filterService.create(req.body);
    return ApiResponse.created(res, item, 'Filter created successfully');
  };

  update = async (req, res) => {
    const item = await this.filterService.update(req.params.id, req.body);
    return ApiResponse.success(res, item, 'Filter updated successfully');
  };

  remove = async (req, res) => {
    await this.filterService.remove(req.params.id);
    return ApiResponse.success(res, { id: req.params.id }, 'Filter deleted successfully');
  };

  restore = async (req, res) => {
    const item = await this.filterService.restore(req.params.id);
    return ApiResponse.success(res, item, 'Filter restored successfully');
  };

  listValues = async (req, res) => {
    const items = await this.filterService.listValues(req.params.filterId);
    return ApiResponse.success(res, items, 'Filter values fetched successfully');
  };

  createValue = async (req, res) => {
    const item = await this.filterService.createValue(req.params.filterId, req.body);
    return ApiResponse.created(res, item, 'Filter value created successfully');
  };

  updateValue = async (req, res) => {
    const item = await this.filterService.updateValue(req.params.valueId, req.body);
    return ApiResponse.success(res, item, 'Filter value updated successfully');
  };

  removeValue = async (req, res) => {
    await this.filterService.removeValue(req.params.valueId);
    return ApiResponse.success(res, { id: req.params.valueId }, 'Filter value deleted successfully');
  };

  getAdminStats = async (_req, res) => {
    const stats = await this.filterService.getAdminStats();
    return ApiResponse.success(res, stats, 'Filter stats retrieved successfully');
  };
}

export class HygieneKitController {
  constructor(hygieneKitService) {
    this.hygieneKitService = hygieneKitService;
  }

  getDefault = async (_req, res) => {
    const item = await this.hygieneKitService.getDefaultKit();
    return ApiResponse.success(res, item, 'Default hygiene kit fetched successfully');
  };

  getActive = async (_req, res) => {
    const items = await this.hygieneKitService.getActiveKits();
    return ApiResponse.success(res, items, 'Active hygiene kits fetched successfully');
  };

  getById = async (req, res) => {
    const item = await this.hygieneKitService.getById(req.params.id);
    return ApiResponse.success(res, item, 'Hygiene kit fetched successfully');
  };

  list = async (req, res) => {
    const result = await this.hygieneKitService.list(req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Hygiene kits fetched successfully');
  };

  create = async (req, res) => {
    const item = await this.hygieneKitService.create(req.body, req.file);
    return ApiResponse.created(res, item, 'Hygiene kit created successfully');
  };

  update = async (req, res) => {
    const item = await this.hygieneKitService.update(req.params.id, req.body, req.file);
    return ApiResponse.success(res, item, 'Hygiene kit updated successfully');
  };

  setDefault = async (req, res) => {
    const item = await this.hygieneKitService.setDefault(req.params.id);
    return ApiResponse.success(res, item, 'Default hygiene kit set successfully');
  };

  remove = async (req, res) => {
    await this.hygieneKitService.remove(req.params.id);
    return ApiResponse.success(res, { id: req.params.id }, 'Hygiene kit deleted successfully');
  };

  restore = async (req, res) => {
    const item = await this.hygieneKitService.restore(req.params.id);
    return ApiResponse.success(res, item, 'Hygiene kit restored successfully');
  };

  getAdminStats = async (_req, res) => {
    const stats = await this.hygieneKitService.getAdminStats();
    return ApiResponse.success(res, stats, 'Hygiene kit stats retrieved successfully');
  };
}

export class CouponController {
  constructor(couponService) {
    this.couponService = couponService;
  }

  list = async (req, res) => {
    const result = await this.couponService.list(req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Coupons fetched successfully');
  };

  getAdminStats = async (_req, res) => {
    const stats = await this.couponService.getAdminStats();
    return ApiResponse.success(res, stats, 'Coupon stats retrieved successfully');
  };

  getById = async (req, res) => {
    const item = await this.couponService.getById(req.params.id);
    return ApiResponse.success(res, item, 'Coupon fetched successfully');
  };

  create = async (req, res) => {
    const item = await this.couponService.create(req.body);
    return ApiResponse.created(res, item, 'Coupon created successfully');
  };

  update = async (req, res) => {
    const item = await this.couponService.update(req.params.id, req.body);
    return ApiResponse.success(res, item, 'Coupon updated successfully');
  };

  remove = async (req, res) => {
    await this.couponService.remove(req.params.id);
    return ApiResponse.success(res, { id: req.params.id }, 'Coupon deleted successfully');
  };

  validate = async (req, res) => {
    const { code, amount, orderAmount } = req.body;
    const userId = req.body.userId || req.headers['x-user-id'] || req.user?.id || null;
    const item = await this.couponService.validateCoupon(code, {
      amount: amount ?? orderAmount ?? 0,
      userId,
    });
    return ApiResponse.success(res, item, 'Coupon is valid');
  };

  redeem = async (req, res) => {
    const { code, amount, orderAmount, orderId } = req.body;
    const userId = req.body.userId || req.headers['x-user-id'] || req.user?.id;
    const result = await this.couponService.redeemCoupon({
      code,
      amount: amount ?? orderAmount,
      userId,
      orderId,
    });
    return ApiResponse.success(res, result, 'Coupon redeemed successfully');
  };

  release = async (req, res) => {
    const { orderId, couponId, reason } = req.body;
    const userId = req.body.userId || req.headers['x-user-id'] || req.user?.id;
    const result = await this.couponService.releaseCoupon({
      orderId,
      couponId,
      userId,
      reason,
    });
    return ApiResponse.success(res, result, result.message);
  };
}

