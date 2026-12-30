import { BOOKING_STATUS } from '../models/booking.models.js';

/**
 * Booking access rules (S8).
 *
 * - ADMIN    (admin, super_admin): full booking, including both OTPs.
 * - OWNER    (the customer who booked): may read and cancel. Sees the start OTP, and the
 *            end OTP only once the service has started and any added services are paid —
 *            the customer reads it out to the beautician at the end of the visit.
 * - BEAUTICIAN (assigned to the booking): may read and run the service, but never sees
 *            either OTP, otherwise they could start/complete a visit without the customer.
 * - INTERNAL (in-process callers such as event consumers): trusted, full access.
 * Anyone else gets "not found" so booking ids cannot be probed.
 */

export const BOOKING_ACCESS = Object.freeze({
  ADMIN: 'ADMIN',
  OWNER: 'OWNER',
  BEAUTICIAN: 'BEAUTICIAN',
  INTERNAL: 'INTERNAL',
});

export const INTERNAL_ACTOR = Object.freeze({ internal: true, userId: 'SYSTEM', role: 'system' });

const ADMIN_ROLES = new Set(['admin', 'super_admin']);
const BEAUTICIAN_ROLES = new Set(['beautician', 'partner', 'provider']);

const END_OTP_VISIBLE_STATUSES = new Set([
  BOOKING_STATUS.STARTED,
  BOOKING_STATUS.IN_PROGRESS,
  BOOKING_STATUS.SERVICES_COMPLETED,
  BOOKING_STATUS.COMPLETION_PENDING,
  BOOKING_STATUS.COMPLETED,
]);

// A customer may cancel only before the service has started.
export const CUSTOMER_CANCELLABLE_STATUSES = new Set([
  BOOKING_STATUS.DRAFT,
  BOOKING_STATUS.PENDING_PAYMENT,
  BOOKING_STATUS.PAYMENT_PROCESSING,
  BOOKING_STATUS.CONFIRMED,
  BOOKING_STATUS.ASSIGNMENT_PENDING,
  BOOKING_STATUS.PARTIALLY_ASSIGNED,
  BOOKING_STATUS.ASSIGNED,
  BOOKING_STATUS.ARRIVING,
  BOOKING_STATUS.RESCHEDULED,
]);

const NOT_STARTED_STATUSES = new Set([
  BOOKING_STATUS.CONFIRMED,
  BOOKING_STATUS.ASSIGNMENT_PENDING,
  BOOKING_STATUS.PARTIALLY_ASSIGNED,
  BOOKING_STATUS.ASSIGNED,
  BOOKING_STATUS.ARRIVING,
  BOOKING_STATUS.RESCHEDULED,
]);

export function actorFromRequest(req) {
  return {
    userId: req.headers['x-user-id'] || req.user?.id || null,
    role: String(req.headers['x-user-role'] || req.user?.role || '').toLowerCase(),
  };
}

function isAssignedBeautician(booking, userId) {
  if (!userId) return false;
  const uid = String(userId);
  const assignments = booking.beauticianAssignments || [];
  if (assignments.some((a) => String(a.beauticianId) === uid || String(a.beauticianUserId || '') === uid)) {
    return true;
  }
  return (booking.items || []).some((item) => String(item.assignedBeauticianId || '') === uid);
}

/**
 * @returns {string|null} one of BOOKING_ACCESS, or null when the actor may not see the booking
 */
export function resolveBookingAccess(booking, actor) {
  if (!booking || !actor) return null;
  if (actor.internal) return BOOKING_ACCESS.INTERNAL;

  const role = String(actor.role || '').toLowerCase();
  if (ADMIN_ROLES.has(role)) return BOOKING_ACCESS.ADMIN;

  const uid = actor.userId ? String(actor.userId) : null;
  if (!uid) return null;

  if (String(booking.accountOwnerId || '') === uid || String(booking.userId || '') === uid) {
    return BOOKING_ACCESS.OWNER;
  }
  if (BEAUTICIAN_ROLES.has(role) && isAssignedBeautician(booking, uid)) {
    return BOOKING_ACCESS.BEAUTICIAN;
  }
  return null;
}

/**
 * Plain-object view of a booking with OTPs removed according to the caller's access.
 * ADMIN and INTERNAL receive the booking unchanged.
 */
export function toBookingView(booking, access) {
  if (!booking || access === BOOKING_ACCESS.ADMIN || access === BOOKING_ACCESS.INTERNAL) {
    return booking;
  }

  const view = typeof booking.toObject === 'function' ? booking.toObject() : { ...booking };
  if (access === BOOKING_ACCESS.BEAUTICIAN) {
    delete view.startOtp;
    delete view.endOtp;
  }
  return view;
}

/**
 * Server-side "professional is late" check used for the cancellation fee waiver (S13):
 * the scheduled start plus a grace period has passed and the service has not started.
 */
export function isProfessionalDelayed(booking, { now = Date.now(), graceMinutes = 15 } = {}) {
  if (!booking?.scheduledStartTime || !NOT_STARTED_STATUSES.has(booking.status)) return false;
  const scheduledStart = new Date(booking.scheduledStartTime).getTime();
  if (Number.isNaN(scheduledStart)) return false;
  return now > scheduledStart + graceMinutes * 60 * 1000;
}
