import { ApiResponse } from '@getready/errors';

export class ReviewController {
  constructor(reviewService) {
    this.reviewService = reviewService;
  }

  list = async (req, res) => {
    const result = await this.reviewService.list(req.query);
    return ApiResponse.paginated(
      res,
      result.items,
      {
        page: result.page,
        limit: result.limit,
        total: result.total,
        totalPages: result.totalPages,
        hasNext: result.page < result.totalPages,
        hasPrevious: result.page > 1,
      },
      'Reviews fetched successfully',
    );
  };

  getById = async (req, res) => {
    const item = await this.reviewService.getById(req.params.id);
    return ApiResponse.success(res, item, 'Review fetched successfully');
  };

  getMine = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const { bookingId, serviceId } = req.query;
    if (!userId || !bookingId || !serviceId) {
      return ApiResponse.success(res, null, 'No review found');
    }
    const review = await this.reviewService.getForCustomerBooking(userId, bookingId, serviceId);
    return ApiResponse.success(res, review, 'Review fetched successfully');
  };

  /** Customer/beautician app: approved reviews of one service, beautician, or booking (M5). */
  listPublic = async (req, res) => {
    const { serviceId, beauticianId, bookingId, page, limit } = req.query;
    if (!serviceId && !beauticianId && !bookingId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'serviceId, beauticianId, or bookingId is required' },
      });
    }
    const result = await this.reviewService.list({ serviceId, beauticianId, bookingId, page, limit, status: 'APPROVED' });
    return ApiResponse.paginated(res, result.items, { page: result.page, limit: result.limit, total: result.total }, 'Reviews retrieved successfully');
  };

  create = async (req, res) => {
    const authorId = req.headers['x-user-id'] || req.user?.id;
    const role = String(req.headers['x-user-role'] || '').toLowerCase();
    const isStaff = ['admin', 'super_admin', 'ops', 'support'].includes(role);
    // S12: customers review through their own completed booking; only staff create free-form reviews.
    const item = isStaff || !authorId
      ? await this.reviewService.create(req.body)
      : await this.reviewService.createForCustomer(authorId, req.body || {});
    return ApiResponse.created(res, item, 'Review created successfully');
  };

  update = async (req, res) => {
    const item = await this.reviewService.update(req.params.id, req.body);
    return ApiResponse.success(res, item, 'Review updated successfully');
  };

  delete = async (req, res) => {
    const result = await this.reviewService.delete(req.params.id);
    return ApiResponse.success(res, result, 'Review deleted successfully');
  };

  getAdminStats = async (req, res) => {
    const stats = await this.reviewService.getAdminStats(req.query);
    return ApiResponse.success(res, stats, 'Review stats retrieved successfully');
  };
}
