import { Router } from 'express';

// Customers send only these fields; identity and moderation are decided server-side (S12).
const OBJECT_ID = /^[a-f0-9]{24}$/i;
function validateReview(req, res, next) {
  const role = String(req.headers['x-user-role'] || '').toLowerCase();
  if (['admin', 'super_admin', 'ops', 'support'].includes(role)) return next();
  const { bookingId, serviceId, rating, comment, title } = req.body || {};
  const problems = [];
  if (!OBJECT_ID.test(String(bookingId))) problems.push('bookingId');
  if (!OBJECT_ID.test(String(serviceId))) problems.push('serviceId');
  if (!(Number.isInteger(Number(rating)) && Number(rating) >= 1 && Number(rating) <= 5)) problems.push('rating (1-5)');
  if (comment != null && String(comment).length > 1000) problems.push('comment (max 1000 chars)');
  if (title != null && String(title).length > 120) problems.push('title (max 120 chars)');
  if (problems.length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid: ' + problems.join(', ') } });
  }
  req.body = { bookingId, serviceId, rating: Number(rating), comment, title };
  return next();
}

export function createReviewRoutes(controller) {
  const router = Router();
  router.get('/admin/stats', controller.getAdminStats);
  router.get('/public', controller.listPublic);
  router.get('/mine', controller.getMine);
  router.get('/', controller.list);
  router.get('/:id', controller.getById);
  router.post('/', validateReview, controller.create);
  router.patch('/:id', controller.update);
  router.put('/:id', controller.update);
  router.delete('/:id', controller.delete);
  return router;
}
