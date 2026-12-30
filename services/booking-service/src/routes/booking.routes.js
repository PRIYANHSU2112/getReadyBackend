import { Router } from 'express';
import multer from 'multer';
import { validate } from '@getready/validation';
import { bookingValidator } from '../validators/booking.validation.js';

// Before/after service proof photos: images only, 10 MB.
const proofPhotoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpe?g|png|webp|heic|heif)$/i.test(file.mimetype)) return cb(null, true);
    const err = new Error('Photos must be JPEG, PNG, WEBP or HEIC.');
    err.statusCode = 400;
    err.code = 'VALIDATION_ERROR';
    return cb(err);
  },
}).single('photo');

export function createSlotRoutes(ctrl) {
  const router = Router();
  router.get('/available', ctrl.listAvailable);
  router.post('/hold', validate(bookingValidator, 'holdSlot'), ctrl.hold);
  router.post('/release', validate(bookingValidator, 'releaseSlot'), ctrl.release);

  router.get('/', ctrl.listAdmin);
  router.post('/bulk', validate(bookingValidator, 'bulkCreateSlots'), ctrl.bulkCreate);
  router.post('/', validate(bookingValidator, 'createSlot'), ctrl.create);
  router.get('/:id', ctrl.getById);
  router.patch('/:id', ctrl.update);
  router.delete('/:id', ctrl.remove);
  return router;
}

export function createCalendarRoutes(calendarCtrl) {
  const router = Router();

  // Multi-view and sub-resource Calendar APIs
  router.get('/today', calendarCtrl.getTodayAppointments);
  router.get('/summary', validate(bookingValidator, 'calendarSummaryQuery'), calendarCtrl.getSummary);
  router.get('/availability', validate(bookingValidator, 'availabilityQuery'), calendarCtrl.getAvailability);
  router.get('/conflicts', calendarCtrl.getConflicts);

  // View-specific aliases
  router.get('/month', (req, res, next) => {
    req.query.view = 'month';
    return calendarCtrl.getCalendar(req, res, next);
  });
  router.get('/week', (req, res, next) => {
    req.query.view = 'week';
    return calendarCtrl.getCalendar(req, res, next);
  });
  router.get('/day', (req, res, next) => {
    req.query.view = 'day';
    return calendarCtrl.getCalendar(req, res, next);
  });
  router.get('/agenda', (req, res, next) => {
    req.query.view = 'agenda';
    return calendarCtrl.getCalendar(req, res, next);
  });

  // Base Calendar Query API (supports view=day|week|month|agenda)
  router.get('/', validate(bookingValidator, 'calendarQuery'), calendarCtrl.getCalendar);

  return router;
}

export function createBookingRoutes(ctrl, calendarCtrl = null) {
  const router = Router();

  // 1. Calendar Nested Endpoints (for /api/v1/bookings/calendar)
  if (calendarCtrl) {
    router.get('/calendar/today', calendarCtrl.getTodayAppointments);
    router.get('/calendar/summary', validate(bookingValidator, 'calendarSummaryQuery'), calendarCtrl.getSummary);
    router.get('/calendar/availability', validate(bookingValidator, 'availabilityQuery'), calendarCtrl.getAvailability);
    router.get('/calendar/conflicts', calendarCtrl.getConflicts);
    router.get('/calendar', validate(bookingValidator, 'calendarQuery'), calendarCtrl.getCalendar);
  }

  // 2. Authoritative Pre-booking Preview
  router.post('/preview', validate(bookingValidator, 'previewBooking'), ctrl.preview);

  // 3. Analytics & Operations Command Center
  router.get('/analytics/dashboard/kpis', ctrl.getDashboardKPIs);
  router.get('/analytics/dashboard/charts', ctrl.getDashboardCharts);
  router.get('/analytics/dashboard', ctrl.getDashboardAnalytics);
  router.get('/operations/live', ctrl.getLiveOperations);

  // 4. Booking Listings & Admin Stats
  router.get('/admin/stats', ctrl.getDashboardKPIs);
  router.get('/my', ctrl.listMyBookings);
  router.get('/admin', ctrl.listAdminBookings);
  router.get('/', ctrl.listAdminBookings);
  router.get('/beautician/my-assignments', ctrl.getBeauticianAssignments);

  // 5. Admin Runtime Settings
  router.get('/admin/settings', ctrl.getSettings);
  router.put('/admin/settings', validate(bookingValidator, 'updateSettings'), ctrl.updateSettings);
  router.patch('/admin/settings', validate(bookingValidator, 'updateSettings'), ctrl.updateSettings);
  router.get('/admin/settings/pincodes', ctrl.listServiceablePincodes);
  router.post('/admin/settings/pincodes', validate(bookingValidator, 'addServiceablePincodes'), ctrl.addServiceablePincodes);
  router.delete('/admin/settings/pincodes/:pincode', ctrl.removeServiceablePincode);

  // 6. Create Booking
  router.post('/', validate(bookingValidator, 'createBooking'), ctrl.create);
  router.post('/checkout', validate(bookingValidator, 'checkout'), ctrl.checkout);

  // 7. Booking Lifecycle & Calendar Operations
  router.get('/:id', ctrl.getById);
  if (calendarCtrl) {
    router.patch('/:id/reschedule', validate(bookingValidator, 'rescheduleBooking'), calendarCtrl.reschedule);
    router.post('/:id/complete', validate(bookingValidator, 'completeBooking'), calendarCtrl.complete);
  }
  // Beautician assignment lifecycle (ownership and transitions enforced in the service)
  router.post('/:id/respond', validate(bookingValidator, 'respondToAssignment'), ctrl.respondToAssignment);
  router.post('/:id/accept', (req, res, next) => {
    req.body = { ...req.body, action: 'ACCEPT' };
    return validate(bookingValidator, 'respondToAssignment')(req, res, next);
  }, ctrl.respondToAssignment);
  router.post('/:id/reject', (req, res, next) => {
    req.body = { ...req.body, action: 'REJECT' };
    return validate(bookingValidator, 'respondToAssignment')(req, res, next);
  }, ctrl.respondToAssignment);
  router.patch('/:id/progress', validate(bookingValidator, 'assignmentProgress'), ctrl.updateAssignmentProgress);

  // OTP resend (rate limited in the service; the code is delivered by notification only)
  router.post('/:id/otp/resend', validate(bookingValidator, 'resendOtp'), ctrl.resendOtp);
  router.post('/:id/start-otp/resend', (req, res, next) => {
    req.body = { ...req.body, type: 'START' };
    return validate(bookingValidator, 'resendOtp')(req, res, next);
  }, ctrl.resendOtp);
  router.post('/:id/end-otp/resend', (req, res, next) => {
    req.body = { ...req.body, type: 'END' };
    return validate(bookingValidator, 'resendOtp')(req, res, next);
  }, ctrl.resendOtp);

  router.post('/:id/start-otp/verify', validate(bookingValidator, 'verifyOtp'), ctrl.verifyStartOtp);
  router.post('/:id/customer-ready', ctrl.customerReady);

  // Mid-visit add-ons and their payment gate (End OTP stays locked until paid)
  router.post('/:id/add-ons', validate(bookingValidator, 'proposeAddOns'), ctrl.proposeAddOns);
  router.post('/:id/add-ons/pay-wallet', ctrl.payAddOnsFromWallet);
  router.post('/:id/add-ons/cash-collected', ctrl.addOnCashCollected);
  router.post('/:id/add-ons/:requestId/respond', validate(bookingValidator, 'respondToAddOn'), ctrl.respondToAddOn);
  router.post('/:id/items/:itemId/complete', validate(bookingValidator, 'completeItem'), ctrl.completeServiceItem);
  router.post('/:id/end-otp/verify', validate(bookingValidator, 'verifyOtp'), ctrl.verifyEndOtp);
  router.post('/:id/photos', proofPhotoUpload, ctrl.uploadProofPhoto);
  router.get('/:id/cancel-preview', ctrl.cancelPreview);
  router.post('/:id/cancel', validate(bookingValidator, 'cancelBooking'), ctrl.cancel);
  router.get('/:id/eligible-beauticians', ctrl.getEligibleBeauticians);
  router.post('/:id/assign', validate(bookingValidator, 'adminAssign'), ctrl.adminAssign);

  return router;
}

export function createReportsRoutes(ctrl) {
  const router = Router();
  router.get('/', ctrl.listReports);
  return router;
}

export function createSettingsRoutes(ctrl) {
  const router = Router();
  router.get('/pincode/check', ctrl.checkPincode);
  router.get('/pincodes', ctrl.listServiceablePincodes);
  router.post('/pincodes', validate(bookingValidator, 'addServiceablePincodes'), ctrl.addServiceablePincodes);
  router.delete('/pincodes/:pincode', ctrl.removeServiceablePincode);
  router.get('/', ctrl.getSettings);
  router.put('/', validate(bookingValidator, 'updateSettings'), ctrl.updateSettings);
  router.patch('/', validate(bookingValidator, 'updateSettings'), ctrl.updateSettings);
  return router;
}
