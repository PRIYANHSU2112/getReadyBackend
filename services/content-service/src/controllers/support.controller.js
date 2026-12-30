import { ApiResponse, ForbiddenError } from '@getready/errors';
import { isSupportStaff } from '../services/support.service.js';

/**
 * The only identity the controller trusts: x-user-* headers, which the API
 * gateway strips from client requests and re-sets from a verified access token.
 */
function actorOf(req) {
  const userId = req.headers['x-user-id'] || req.user?.id || null;
  const role = req.headers['x-user-role'] || req.user?.role || '';
  return { userId, role, isStaff: isSupportStaff(role) };
}

export class SupportController {
  constructor(supportService) {
    this.supportService = supportService;
  }

  list = async (req, res) => {
    const result = await this.supportService.list(req.query, actorOf(req));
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
      'Support tickets fetched successfully',
    );
  };

  getById = async (req, res) => {
    const item = await this.supportService.getById(req.params.id, actorOf(req));
    return ApiResponse.success(res, item, 'Support ticket fetched successfully');
  };

  create = async (req, res) => {
    // S12: ownership and triage fields are decided from the request identity, not the body.
    const item = await this.supportService.create(req.body || {}, actorOf(req));
    return ApiResponse.created(res, item, 'Support ticket created successfully');
  };

  addMessage = async (req, res) => {
    const result = await this.supportService.addMessage(req.params.id, req.body || {}, actorOf(req));
    return ApiResponse.created(res, result, 'Message sent successfully');
  };

  markAsRead = async (req, res) => {
    const ticket = await this.supportService.markAsRead(req.params.id, actorOf(req));
    return ApiResponse.success(res, ticket, 'Messages marked as read');
  };

  update = async (req, res) => {
    const item = await this.supportService.update(req.params.id, req.body || {}, actorOf(req));
    return ApiResponse.success(res, item, 'Support ticket updated successfully');
  };

  delete = async (req, res) => {
    const result = await this.supportService.delete(req.params.id, actorOf(req));
    return ApiResponse.success(res, result, 'Support ticket deleted successfully');
  };

  getAdminStats = async (req, res) => {
    if (!actorOf(req).isStaff) throw new ForbiddenError('Support staff access required');
    const stats = await this.supportService.getAdminStats(req.query);
    return ApiResponse.success(res, stats, 'Support ticket stats retrieved successfully');
  };
}
