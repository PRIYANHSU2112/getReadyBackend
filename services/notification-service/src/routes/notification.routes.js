import { Router } from 'express';
import { validate } from '@getready/validation';
import { notificationValidator } from '../validators/notification.validation.js';

export function createNotificationRoutes(notificationController) {
  const router = Router();

  router.get('/admin/stats', notificationController.getAdminStats);
  router.get('/admin', notificationController.listAdmin);
  router.post('/broadcast', validate(notificationValidator.broadcast), notificationController.broadcast);
  router.post('/admin/broadcast', validate(notificationValidator.broadcast), notificationController.broadcast);
  router.post('/admin/:id/retry', notificationController.retryAdmin);
  router.patch('/admin/:id', validate(notificationValidator.updateAdmin), notificationController.updateAdmin);
  router.delete('/admin/:id', notificationController.deleteAdmin);

  router.get('/', (req, res, next) => {
    const userRole = String(req.headers['x-user-role'] || req.user?.role || '').toLowerCase();
    if (['admin', 'super_admin', 'ops', 'support'].includes(userRole) || !req.user?.id) {
      return notificationController.listAdmin(req, res, next);
    }
    return notificationController.listMine(req, res, next);
  });

  // Device tokens (must be registered before "/:id" so DELETE doesn't match it).
  router.post('/device-token', validate(notificationValidator.deviceToken), notificationController.registerDeviceToken);
  router.delete('/device-token', notificationController.unregisterDeviceToken);

  router.patch('/read-all', notificationController.markAllAsRead);
  router.patch('/:id/read', notificationController.markAsRead);
  router.delete('/:id', notificationController.delete);
  router.post('/send', validate(notificationValidator.sendNotification), notificationController.send);

  return router;
}
