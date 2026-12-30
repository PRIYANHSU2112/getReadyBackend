import mongoose from 'mongoose';
import { AppError, HttpStatus, ErrorCodes } from '@getready/errors';
import { logger } from '@getready/logger';
import { SosAlertModel, SOS_STATUS } from '../models/sos.model.js';
import { BeauticianProfileModel } from '../models/beautician.models.js';

const OPEN = [SOS_STATUS.ACTIVE, SOS_STATUS.ACKNOWLEDGED];
const TRAIL_MAX = 60;
const LIVE_BOOKING = ['ARRIVING', 'STARTED', 'IN_PROGRESS', 'SERVICES_COMPLETED', 'ASSIGNED', 'CONFIRMED'];

const notFound = () => new AppError('SOS alert not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);

const toPoint = (loc) => {
  const lat = Number(loc?.latitude);
  const lng = Number(loc?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { type: 'Point', coordinates: [lng, lat], accuracy: Number(loc?.accuracy) || null, at: new Date() };
};

// The services share one MongoDB, so snapshots are direct reads (no extra hop for an emergency).
const collection = (name) => mongoose.connection.collection(name);

export class SosService {
  async #beauticianSnapshot(userId) {
    const [profile, user] = await Promise.all([
      BeauticianProfileModel.findOne({ userId: String(userId) }).select('_id profilePhoto address').lean(),
      mongoose.isValidObjectId(userId)
        ? collection('users').findOne({ _id: new mongoose.Types.ObjectId(String(userId)) }, { projection: { name: 1, phone: 1 } })
        : null,
    ]);
    return {
      profileId: profile?._id ? String(profile._id) : null,
      name: user?.name || null,
      phone: user?.phone || null,
      photoUrl: profile?.profilePhoto?.url || null,
      city: profile?.address?.city || null,
    };
  }

  /** The beautician's own booking (given id, else their live/next one today). */
  async #bookingSnapshot(userId, bookingId) {
    const uid = String(userId);
    const mine = { 'beauticianAssignments.beauticianId': uid };
    let doc = null;
    if (bookingId && mongoose.isValidObjectId(bookingId)) {
      doc = await collection('bookings').findOne({ _id: new mongoose.Types.ObjectId(String(bookingId)), ...mine });
    }
    if (!doc) {
      doc = await collection('bookings').findOne(
        { ...mine, status: { $in: LIVE_BOOKING } },
        { sort: { updatedAt: -1 } },
      );
    }
    if (!doc) return { bookingId: null, booking: {} };
    const a = doc.addressSnapshot || {};
    return {
      bookingId: String(doc._id),
      booking: {
        bookingNumber: doc.bookingNumber || null,
        status: doc.status || null,
        scheduledDate: doc.scheduledDate || null,
        scheduledStartTime: doc.scheduledStartTime || null,
        customerName: a.recipientName || doc.participants?.[0]?.name || null,
        customerPhone: a.phoneNumber || doc.participants?.[0]?.mobileNumber || null,
        address: [a.addressLine1, a.addressLine2, a.locality, a.city, a.pincode].filter(Boolean).join(', ') || null,
        services: (doc.items || []).map((i) => i.serviceName).filter(Boolean),
      },
    };
  }

  /** Beautician raises SOS. Re-raising while one is open refreshes it instead of duplicating. */
  async raise(userId, { location, bookingId, message } = {}) {
    const point = toPoint(location);
    const existing = await SosAlertModel.findOne({ beauticianUserId: String(userId), status: { $in: OPEN } });
    if (existing) {
      if (point) {
        existing.location = point;
        existing.locationTrail = [...existing.locationTrail, point].slice(-TRAIL_MAX);
      }
      existing.status = SOS_STATUS.ACTIVE; // re-escalate if it had been acknowledged
      if (message) existing.message = message;
      await existing.save();
      return existing;
    }

    const [beautician, bookingPart] = await Promise.all([
      this.#beauticianSnapshot(userId),
      this.#bookingSnapshot(userId, bookingId),
    ]);
    const alert = await SosAlertModel.create({
      beauticianUserId: String(userId),
      beautician,
      location: point,
      locationTrail: point ? [point] : [],
      ...bookingPart,
      message: message || null,
    });
    logger.warn({ sosId: String(alert._id), beauticianUserId: String(userId), bookingId: bookingPart.bookingId }, 'SOS raised');
    return alert;
  }

  async updateLocation(userId, id, location) {
    const point = toPoint(location);
    if (!point) throw new AppError('Valid latitude/longitude required', HttpStatus.BAD_REQUEST, ErrorCodes.VALIDATION_ERROR);
    const updated = await SosAlertModel.findOneAndUpdate(
      { _id: id, beauticianUserId: String(userId), status: { $in: OPEN } },
      { $set: { location: point }, $push: { locationTrail: { $each: [point], $slice: -TRAIL_MAX } } },
      { new: true },
    );
    if (!updated) throw notFound();
    return updated;
  }

  async cancel(userId, id) {
    const updated = await SosAlertModel.findOneAndUpdate(
      { _id: id, beauticianUserId: String(userId), status: { $in: OPEN } },
      { $set: { status: SOS_STATUS.CANCELLED, resolvedAt: new Date(), resolvedBy: String(userId), resolutionNotes: 'Cancelled by beautician' } },
      { new: true },
    );
    if (!updated) throw notFound();
    return updated;
  }

  async getMyActive(userId) {
    return SosAlertModel.findOne({ beauticianUserId: String(userId), status: { $in: OPEN } }).lean();
  }

  // ── Admin ──
  /** Polled every few seconds by the admin panel: open alerts only, slim projection. */
  async listOpen() {
    const items = await SosAlertModel.find({ status: { $in: OPEN } })
      .select('beautician location bookingId booking.bookingNumber booking.customerName booking.address status createdAt updatedAt acknowledgedAt')
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    return {
      items: items.map((i) => ({ ...i, id: String(i._id) })),
      unacknowledged: items.filter((i) => i.status === SOS_STATUS.ACTIVE).length,
    };
  }

  async list({ page = 1, limit = 20, status } = {}) {
    const p = Math.max(1, Number(page) || 1);
    const l = Math.min(100, Math.max(1, Number(limit) || 20));
    const filter = status && Object.values(SOS_STATUS).includes(status) ? { status } : {};
    const [items, total] = await Promise.all([
      SosAlertModel.find(filter).select('-locationTrail').sort({ createdAt: -1 }).skip((p - 1) * l).limit(l).lean(),
      SosAlertModel.countDocuments(filter),
    ]);
    return { items: items.map((i) => ({ ...i, id: String(i._id) })), meta: { page: p, limit: l, total, totalPages: Math.ceil(total / l) } };
  }

  async getById(id) {
    if (!mongoose.isValidObjectId(id)) throw notFound();
    const alert = await SosAlertModel.findById(id).lean();
    if (!alert) throw notFound();
    return { ...alert, id: String(alert._id) };
  }

  async acknowledge(id, adminId) {
    const updated = await SosAlertModel.findOneAndUpdate(
      { _id: id, status: SOS_STATUS.ACTIVE },
      { $set: { status: SOS_STATUS.ACKNOWLEDGED, acknowledgedBy: String(adminId || 'ADMIN'), acknowledgedAt: new Date() } },
      { new: true },
    );
    if (!updated) throw notFound();
    return updated;
  }

  async resolve(id, adminId, notes) {
    const updated = await SosAlertModel.findOneAndUpdate(
      { _id: id, status: { $in: OPEN } },
      {
        $set: {
          status: SOS_STATUS.RESOLVED,
          resolvedBy: String(adminId || 'ADMIN'),
          resolvedAt: new Date(),
          resolutionNotes: notes ? String(notes).slice(0, 2000) : null,
        },
      },
      { new: true },
    );
    if (!updated) throw notFound();
    return updated;
  }
}

export const sosService = new SosService();
export default sosService;
