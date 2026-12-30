import { Router } from 'express';
import { ApiResponse, AppError, HttpStatus, ErrorCodes } from '@getready/errors';
import { sosService as defaultSosService } from '../services/sos.service.js';

const ADMIN_ROLES = new Set(['admin', 'super_admin']);
const roleOf = (req) => String(req.headers['x-user-role'] || req.user?.role || '').toLowerCase();
const callerId = (req) => {
  const id = req.headers['x-user-id'] || req.user?.id;
  if (!id) throw new AppError('Authentication required', HttpStatus.UNAUTHORIZED, ErrorCodes.UNAUTHORIZED);
  return String(id);
};
const requireBeautician = (req) => {
  if (roleOf(req) !== 'beautician') throw new AppError('Only partners can raise SOS', HttpStatus.FORBIDDEN, ErrorCodes.FORBIDDEN);
  return callerId(req);
};
// The gateway already restricts /sos/admin/* to admins; this is defence in depth.
const requireAdmin = (req) => {
  if (!ADMIN_ROLES.has(roleOf(req))) throw new AppError('Admin access required', HttpStatus.FORBIDDEN, ErrorCodes.FORBIDDEN);
  return callerId(req);
};

export function createSosRoutes(sosService = defaultSosService) {
  const router = Router();

  // ── Admin (registered first so "/admin" never matches "/:id") ──
  router.get('/admin/active', async (req, res) => {
    requireAdmin(req);
    res.set('Cache-Control', 'no-store');
    return ApiResponse.success(res, await sosService.listOpen(), 'Open SOS alerts');
  });
  router.get('/admin', async (req, res) => {
    requireAdmin(req);
    const result = await sosService.list(req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'SOS alerts');
  });
  router.get('/admin/:id', async (req, res) => {
    requireAdmin(req);
    return ApiResponse.success(res, await sosService.getById(req.params.id), 'SOS alert');
  });
  router.patch('/admin/:id/acknowledge', async (req, res) => {
    const adminId = requireAdmin(req);
    return ApiResponse.success(res, await sosService.acknowledge(req.params.id, adminId), 'SOS acknowledged');
  });
  router.patch('/admin/:id/resolve', async (req, res) => {
    const adminId = requireAdmin(req);
    return ApiResponse.success(res, await sosService.resolve(req.params.id, adminId, req.body?.notes), 'SOS resolved');
  });

  // ── Beautician ──
  router.get('/me/active', async (req, res) => {
    const uid = requireBeautician(req);
    return ApiResponse.success(res, await sosService.getMyActive(uid), 'Active SOS');
  });
  router.post('/', async (req, res) => {
    const uid = requireBeautician(req);
    const { location, bookingId, message } = req.body || {};
    const alert = await sosService.raise(uid, { location, bookingId, message });
    return ApiResponse.created(res, alert, 'SOS sent — our safety team has been alerted');
  });
  router.patch('/:id/location', async (req, res) => {
    const uid = requireBeautician(req);
    return ApiResponse.success(res, await sosService.updateLocation(uid, req.params.id, req.body?.location), 'Location updated');
  });
  router.post('/:id/cancel', async (req, res) => {
    const uid = requireBeautician(req);
    return ApiResponse.success(res, await sosService.cancel(uid, req.params.id), 'SOS cancelled');
  });

  return router;
}
