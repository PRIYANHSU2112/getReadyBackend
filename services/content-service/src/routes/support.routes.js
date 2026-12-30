import { Router } from 'express';

export function createSupportRoutes(controller) {
  const router = Router();
  router.get('/admin/stats', controller.getAdminStats);
  router.get('/', controller.list);
  router.get('/:id', controller.getById);
  router.post('/', controller.create);
  router.post('/:id/messages', controller.addMessage);
  router.post('/:id/read', controller.markAsRead);
  router.patch('/:id', controller.update);
  router.put('/:id', controller.update);
  router.delete('/:id', controller.delete);
  return router;
}
