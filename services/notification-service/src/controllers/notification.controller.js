import { ApiResponse, HttpStatus } from '@getready/errors';

export class NotificationController {
  constructor(notificationService, pushService = null) {
    this.notificationService = notificationService;
    this.pushService = pushService;
  }

  // POST /notifications/device-token — the caller registers this install for push.
  registerDeviceToken = async (req, res) => {
    const userId = req.user?.id;
    if (!userId) return ApiResponse.error(res, 'Authentication required', HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED');
    const { token, platform, app } = req.body || {};
    await this.pushService.registerToken({ userId, token, platform, app });
    return ApiResponse.success(res, { registered: true }, 'Device registered for notifications');
  };

  // DELETE /notifications/device-token — on logout; only the caller's own token(s).
  unregisterDeviceToken = async (req, res) => {
    const userId = req.user?.id;
    if (!userId) return ApiResponse.error(res, 'Authentication required', HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED');
    await this.pushService.unregisterToken({ userId, token: req.body?.token || req.query?.token });
    return ApiResponse.success(res, { registered: false }, 'Device unregistered');
  };

  listMine = async (req, res) => {
    const userId = req.user.id || req.user._id;
    const userRole = req.headers['x-user-role'] || req.user?.role || '';
    const { limit = 20, page = 1 } = req.query;
    const skip = (Number(page) - 1) * Number(limit);

    const result = await this.notificationService.listForUser(userId, {
      limit: Number(limit),
      skip,
      role: userRole,
    });

    return ApiResponse.success(res, result.notifications, 'Notifications retrieved successfully', HttpStatus.OK, {
      total: result.total,
      page: Number(page),
      limit: Number(limit),
    });
  };

  markAsRead = async (req, res) => {
    const userId = req.user.id || req.user._id;
    const { id } = req.params;
    const notification = await this.notificationService.markAsRead(id, userId);
    return ApiResponse.success(res, notification, 'Notification marked as read');
  };

  markAllAsRead = async (req, res) => {
    const userId = req.user.id || req.user._id;
    const userRole = req.headers['x-user-role'] || req.user?.role || '';
    const result = await this.notificationService.markAllAsRead(userId, userRole);
    return ApiResponse.success(res, result, 'All notifications marked as read');
  };

  delete = async (req, res) => {
    const userId = req.user.id || req.user._id;
    const { id } = req.params;
    await this.notificationService.delete(id, userId);
    return ApiResponse.success(res, null, 'Notification deleted successfully');
  };

  send = async (req, res) => {
    const notification = await this.notificationService.sendNotification(req.body);
    return ApiResponse.success(res, notification, 'Notification sent successfully', HttpStatus.CREATED);
  };

  listAdmin = async (req, res) => {
    const { limit = 20, page = 1, channel, audience, read, search } = req.query;
    const result = await this.notificationService.listAdmin({
      limit: Number(limit),
      page: Number(page),
      channel,
      audience,
      read,
      search,
    });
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
      'Admin notifications retrieved successfully',
    );
  };

  getAdminStats = async (_req, res) => {
    const stats = await this.notificationService.getAdminStats();
    return ApiResponse.success(res, stats, 'Notification stats retrieved successfully');
  };

  broadcast = async (req, res) => {
    const notification = await this.notificationService.broadcast(req.body);
    return ApiResponse.success(res, notification, 'Broadcast notification dispatched successfully', HttpStatus.CREATED);
  };

  updateAdmin = async (req, res) => {
    const { id } = req.params;
    const updated = await this.notificationService.updateAdminNotification(id, req.body);
    if (!updated) {
      return ApiResponse.error(res, 'Notification not found', HttpStatus.NOT_FOUND, 'NOT_FOUND');
    }
    return ApiResponse.success(res, updated, 'Notification updated successfully');
  };

  deleteAdmin = async (req, res) => {
    const { id } = req.params;
    const deleted = await this.notificationService.deleteAdminNotification(id);
    if (!deleted) {
      return ApiResponse.error(res, 'Notification not found', HttpStatus.NOT_FOUND, 'NOT_FOUND');
    }
    return ApiResponse.success(res, null, 'Notification deleted successfully');
  };

  retryAdmin = async (req, res) => {
    const { id } = req.params;
    const result = await this.notificationService.retryNotification(id);
    if (!result) {
      return ApiResponse.error(res, 'Notification not found', HttpStatus.NOT_FOUND, 'NOT_FOUND');
    }
    return ApiResponse.success(res, result, 'Notification retry processed');
  };
}

