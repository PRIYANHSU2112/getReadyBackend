import { ApiResponse } from '@getready/errors';
import { CheckoutClients } from '../services/checkout.clients.js';
import { getOrCreateBookingSettings, BookingSettingsModel, invalidateSettingsCache } from '../models/booking-settings.model.js';
import { BookingAnalyticsService } from '../services/booking.analytics.js';
import { actorFromRequest } from '../services/booking.access.js';

export class SlotController {
  constructor(slotService) {
    this.slotService = slotService;
  }

  listAvailable = async (req, res) => {
    const items = await this.slotService.listAvailable(req.query);
    return ApiResponse.success(res, items, 'Available slots fetched successfully');
  };

  listAdmin = async (req, res) => {
    const result = await this.slotService.listAdmin(req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Slots fetched successfully');
  };

  getById = async (req, res) => {
    const item = await this.slotService.getById(req.params.id);
    return ApiResponse.success(res, item, 'Slot fetched successfully');
  };

  create = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const item = await this.slotService.create(req.body, userId);
    return ApiResponse.created(res, item, 'Slot created successfully');
  };

  bulkCreate = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const result = await this.slotService.bulkCreate(req.body, userId);
    return ApiResponse.created(res, result, `${result.createdCount} slots created successfully`);
  };

  update = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const item = await this.slotService.update(req.params.id, req.body, userId);
    return ApiResponse.success(res, item, 'Slot updated successfully');
  };

  remove = async (req, res) => {
    await this.slotService.remove(req.params.id);
    return ApiResponse.success(res, { id: req.params.id }, 'Slot cancelled successfully');
  };

  hold = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const result = await this.slotService.holdSlot(userId, req.body);
    return ApiResponse.success(res, result, 'Slot held successfully');
  };

  release = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const result = await this.slotService.releaseSlot(userId, req.body);
    return ApiResponse.success(res, result, 'Slot hold released successfully');
  };
}

export class BookingController {
  constructor(bookingService, checkoutClients = new CheckoutClients()) {
    this.bookingService = bookingService;
    this.checkoutClients = checkoutClients;
  }

  preview = async (req, res) => {
    const accountOwnerId = req.headers['x-user-id'] || req.user?.id || 'guest-user';
    const previewData = await this.bookingService.previewBooking(accountOwnerId, req.body);
    return ApiResponse.success(res, previewData, 'Booking preview generated successfully');
  };

  create = async (req, res) => {
    const accountOwnerId = req.headers['x-user-id'] || req.user?.id || 'guest-user';
    const idempotencyKey = req.headers['x-idempotency-key'] || req.body.idempotencyKey;
    const booking = await this.bookingService.createBooking(accountOwnerId, {
      ...req.body,
      idempotencyKey,
    });
    return ApiResponse.created(res, booking, 'Booking created successfully');
  };

  getById = async (req, res) => {
    const booking = await this.bookingService.getBookingForActor(req.params.id, actorFromRequest(req));
    return ApiResponse.success(res, booking, 'Booking fetched successfully');
  };

  checkout = async (req, res) => {
    const accountOwnerId = req.headers['x-user-id'] || req.user?.id;
    if (!accountOwnerId) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
    }
    const booking = await this.bookingService.checkoutFromCart(accountOwnerId, req.body, this.checkoutClients);
    return ApiResponse.created(res, booking, 'Booking created successfully');
  };

  listMyBookings = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const result = await this.bookingService.listUserBookings(userId, req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Bookings fetched successfully');
  };

  listAdminBookings = async (req, res) => {
    const result = await this.bookingService.listAdminBookings(req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Bookings fetched successfully');
  };

  getBeauticianAssignments = async (req, res) => {
    const beauticianId = req.headers['x-user-id'] || req.user?.id || req.query.beauticianId;
    const result = await this.bookingService.getBeauticianAssignments(beauticianId, req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Assigned bookings fetched successfully');
  };

  resendOtp = async (req, res) => {
    const result = await this.bookingService.resendOtp(req.params.id, req.body, actorFromRequest(req));
    return ApiResponse.success(res, result, 'A new OTP has been sent to the customer');
  };

  respondToAssignment = async (req, res) => {
    const booking = await this.bookingService.respondToAssignment(
      req.params.id,
      req.body,
      actorFromRequest(req),
    );
    const accepted = String(req.body.action).toUpperCase() === 'ACCEPT';
    return ApiResponse.success(res, booking, accepted ? 'Booking accepted' : 'Booking declined');
  };

  updateAssignmentProgress = async (req, res) => {
    const booking = await this.bookingService.updateAssignmentProgress(
      req.params.id,
      req.body,
      actorFromRequest(req),
    );
    const target = String(req.body.status).toUpperCase();
    return ApiResponse.success(
      res,
      booking,
      target === 'EN_ROUTE' ? 'Marked as on the way' : 'Marked as reached',
    );
  };

  verifyStartOtp = async (req, res) => {
    const booking = await this.bookingService.verifyStartOtp(req.params.id, req.body.otp, actorFromRequest(req));
    return ApiResponse.success(res, booking, 'Start OTP verified. Booking started successfully');
  };

  customerReady = async (req, res) => {
    const booking = await this.bookingService.markCustomerReady(req.params.id, actorFromRequest(req));
    return ApiResponse.success(res, booking, 'Your beautician knows you are ready');
  };

  proposeAddOns = async (req, res) => {
    const booking = await this.bookingService.proposeAddOns(req.params.id, req.body.serviceIds, actorFromRequest(req));
    return ApiResponse.success(res, booking, 'Services added');
  };

  respondToAddOn = async (req, res) => {
    const booking = await this.bookingService.respondToAddOn(
      req.params.id,
      req.params.requestId,
      req.body.action,
      actorFromRequest(req),
    );
    return ApiResponse.success(res, booking, req.body.action === 'APPROVE' ? 'Services approved' : 'Services declined');
  };

  payAddOnsFromWallet = async (req, res) => {
    const booking = await this.bookingService.payAddOnsFromWallet(req.params.id, actorFromRequest(req));
    return ApiResponse.success(res, booking, 'Added services paid from your Glow Wallet');
  };

  addOnCashCollected = async (req, res) => {
    const booking = await this.bookingService.markAddOnCashCollected(req.params.id, actorFromRequest(req));
    return ApiResponse.success(res, booking, 'Cash payment recorded');
  };

  completeServiceItem = async (req, res) => {
    const actor = actorFromRequest(req);
    const result = await this.bookingService.completeServiceItem(
      req.params.id,
      req.params.itemId,
      actor.userId,
      req.body.notes,
      actor,
    );
    return ApiResponse.success(res, result, 'Service item marked as completed');
  };

  uploadProofPhoto = async (req, res) => {
    const booking = await this.bookingService.uploadProofPhoto(
      req.params.id,
      String(req.body.kind || '').toUpperCase(),
      req.file,
      actorFromRequest(req),
    );
    return ApiResponse.created(res, booking, 'Photo uploaded');
  };

  verifyEndOtp = async (req, res) => {
    const booking = await this.bookingService.verifyEndOtp(req.params.id, req.body.otp, actorFromRequest(req));
    return ApiResponse.success(res, booking, 'End OTP verified. Booking completed successfully');
  };

  cancelPreview = async (req, res) => {
    const result = await this.bookingService.previewCancellation(req.params.id, actorFromRequest(req));
    return ApiResponse.success(res, result, 'Cancellation preview');
  };

  cancel = async (req, res) => {
    const actor = actorFromRequest(req);
    const booking = await this.bookingService.cancelBooking(req.params.id, actor.userId, { reason: req.body.reason }, actor);
    return ApiResponse.success(res, booking, 'Booking cancelled successfully');
  };

  adminAssign = async (req, res) => {
    const adminId = req.headers['x-user-id'] || req.user?.id || 'ADMIN';
    const booking = await this.bookingService.adminAssignBeauticians(
      req.params.id,
      req.body.assignments,
      'ADMIN',
      adminId,
    );
    return ApiResponse.success(res, booking, 'Beauticians assigned successfully');
  };

  getEligibleBeauticians = async (req, res) => {
    const data = await this.bookingService.getEligibleBeauticians(req.params.id);
    return ApiResponse.success(res, data, 'Eligible beauticians retrieved successfully');
  };

  getDashboardKPIs = async (req, res) => {
    const data = await BookingAnalyticsService.getDashboardKPIs(req.query);
    return ApiResponse.success(res, data, 'Dashboard KPIs retrieved successfully');
  };

  getDashboardCharts = async (req, res) => {
    const data = await BookingAnalyticsService.getDashboardCharts(req.query);
    return ApiResponse.success(res, data, 'Dashboard charts retrieved successfully');
  };

  getDashboardAnalytics = async (req, res) => {
    const data = await BookingAnalyticsService.getDashboardMetrics(req.query);
    return ApiResponse.success(res, data, 'Dashboard analytics retrieved successfully');
  };

  getLiveOperations = async (_req, res) => {
    const data = await BookingAnalyticsService.getLiveOperationsSnapshot();
    return ApiResponse.success(res, data, 'Live operations snapshot retrieved successfully');
  };

  getSettings = async (_req, res) => {
    const settings = await getOrCreateBookingSettings();
    return ApiResponse.success(res, settings, 'Booking settings fetched successfully');
  };

  checkPincode = async (req, res) => {
    const pincode = String(req.query.pincode || '').trim();
    if (!/^\d{6}$/.test(pincode)) {
      return ApiResponse.success(
        res,
        {
          serviceable: false,
          pincode,
          message: 'Please enter a valid 6-digit PIN code.',
        },
        'Pincode serviceability checked',
      );
    }

    const settings = await getOrCreateBookingSettings();
    const list = Array.isArray(settings?.serviceablePincodes)
      ? settings.serviceablePincodes.map((p) => String(p).trim())
      : [];
    const serviceable = list.includes(pincode);

    return ApiResponse.success(
      res,
      {
        serviceable,
        pincode,
        message: serviceable
          ? 'Great news! Get Ready verified beauticians are active in your area.'
          : 'Sorry, our service is currently not available in this area.',
      },
      'Pincode serviceability checked',
    );
  };

  listServiceablePincodes = async (_req, res) => {
    const settings = await getOrCreateBookingSettings();
    const pincodes = Array.isArray(settings?.serviceablePincodes)
      ? settings.serviceablePincodes.map((p) => String(p).trim())
      : [];
    return ApiResponse.success(res, { pincodes }, 'Serviceable pincodes fetched successfully');
  };

  addServiceablePincodes = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const incoming = [
      ...(req.body.pincode ? [req.body.pincode] : []),
      ...(Array.isArray(req.body.pincodes) ? req.body.pincodes : []),
    ].map((p) => String(p).trim());

    const settings = await BookingSettingsModel.findOneAndUpdate(
      { key: 'default' },
      {
        $addToSet: { serviceablePincodes: { $each: incoming } },
        $set: { updatedBy: userId },
      },
      { new: true, upsert: true },
    );
    invalidateSettingsCache();
    return ApiResponse.created(
      res,
      { pincodes: settings.serviceablePincodes || [] },
      'Serviceable pincode(s) added successfully',
    );
  };

  removeServiceablePincode = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const pincode = String(req.params.pincode || '').trim();

    const settings = await BookingSettingsModel.findOneAndUpdate(
      { key: 'default' },
      {
        $pull: { serviceablePincodes: pincode },
        $set: { updatedBy: userId },
      },
      { new: true },
    );
    invalidateSettingsCache();
    return ApiResponse.success(
      res,
      { pincodes: settings?.serviceablePincodes || [], removed: pincode },
      'Serviceable pincode removed successfully',
    );
  };

  updateSettings = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const settings = await BookingSettingsModel.findOneAndUpdate(
      { key: 'default' },
      { $set: { ...req.body, updatedBy: userId } },
      { new: true, upsert: true },
    );
    invalidateSettingsCache();
    return ApiResponse.success(res, settings, 'Booking settings updated successfully');
  };

  listReports = async (req, res) => {
    const reports = [
      { id: 'REP-001', name: 'Daily Revenue & Booking Report', period: 'Today', status: 'READY', format: 'CSV' },
      { id: 'REP-002', name: 'Weekly Partner Payouts & Commission', period: 'Last 7 Days', status: 'READY', format: 'XLSX' },
      { id: 'REP-003', name: 'Monthly Tax & GST Breakdown', period: 'This Month', status: 'READY', format: 'PDF' },
      { id: 'REP-004', name: 'Customer Retention & Loyalty Report', period: 'Last 30 Days', status: 'READY', format: 'CSV' },
      { id: 'REP-005', name: 'Cancellation & SLA Audit Trail', period: 'This Month', status: 'READY', format: 'PDF' },
    ];
    return ApiResponse.paginated(
      res,
      reports,
      { page: 1, limit: 25, total: reports.length, totalPages: 1 },
      'Reports fetched successfully',
    );
  };
}
