import mongoose from 'mongoose';
import { BookingModel, BOOKING_STATUS, ASSIGNMENT_STATUS } from '../models/booking.models.js';
import { bookingCache } from '../cache/booking.cache.js';
import { CheckoutClients } from './checkout.clients.js';
import { logger } from '@getready/logger';

const catalogClients = new CheckoutClients();

// Bookings are scheduled in IST; `scheduledDate` is a "YYYY-MM-DD" string in that zone.
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const istToday = (now = Date.now()) => new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10);

// A job that is happening right now always outranks anything merely scheduled.
const LIVE_STATUSES = [
  BOOKING_STATUS.ARRIVING,
  BOOKING_STATUS.STARTED,
  BOOKING_STATUS.IN_PROGRESS,
  BOOKING_STATUS.SERVICES_COMPLETED,
];
const SCHEDULED_STATUSES = [
  BOOKING_STATUS.CONFIRMED,
  BOOKING_STATUS.ASSIGNMENT_PENDING,
  BOOKING_STATUS.PARTIALLY_ASSIGNED,
  BOOKING_STATUS.ASSIGNED,
];

const AWAITING_PAYMENT = [BOOKING_STATUS.PENDING_PAYMENT, BOOKING_STATUS.PAYMENT_PROCESSING];

const formatTime = (d) =>
  d ? new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : null;

export class BookingHomeService {
  /**
   * User Home Summary: Strictly user-isolated, < 50ms with Redis, < 200ms DB
   */
  async getUserHomeSummary(userId) {
    if (!userId) {
      return {
        unreadNotificationsCount: 0,
        activeBooking: null,
        recentBookings: [],
      };
    }

    const uid = String(userId);
    const cacheKey = `home:user:${uid}:summary`;

    // 1. Try Redis cache
    const cached = await bookingCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    // 2. Query DB concurrently

    // Notification model lookup (if notifications collection exists in same db)
    let unreadCount = 0;
    try {
      const notificationColl = mongoose.connection.collection('notifications');
      unreadCount = await notificationColl.countDocuments({
        userId: new mongoose.Types.ObjectId(uid),
        read: false,
        deletedAt: null,
      });
    } catch {
      unreadCount = 0;
    }

    // Live job first (most recently updated); otherwise the next upcoming one from today on.
    // Past bookings left in a scheduled status must never surface as "upcoming".
    const today = istToday();
    const [liveDoc, upcomingDoc, recentBookingDocs] = await Promise.all([
      BookingModel.findOne({ userId: uid, status: { $in: LIVE_STATUSES } })
        .sort({ updatedAt: -1 })
        .lean(),
      // Also a booking placed in the last 30 min that is still awaiting its online payment, so the card
      // shows up the moment checkout finishes (it flips to CONFIRMED when the payment event lands).
      BookingModel.findOne({
        userId: uid,
        scheduledDate: { $gte: today },
        $or: [
          { status: { $in: SCHEDULED_STATUSES } },
          { status: { $in: AWAITING_PAYMENT }, createdAt: { $gte: new Date(Date.now() - 30 * 60 * 1000) } },
        ],
      })
        .sort({ scheduledDate: 1, scheduledStartTime: 1, createdAt: -1 })
        .lean(),

      BookingModel.find({
        userId: uid,
        status: BOOKING_STATUS.COMPLETED,
      })
        .sort({ createdAt: -1 })
        .limit(3)
        .lean(),
    ]);

    const activeBookingDoc = liveDoc || upcomingDoc;

    // Format Active Booking
    let activeBooking = null;
    if (activeBookingDoc) {
      const primaryItem = activeBookingDoc.items?.[0];
      const assignedBeautician =
        activeBookingDoc.beauticianAssignments?.[0]?.beauticianName ||
        primaryItem?.assignedBeauticianName ||
        null;
      const assignedBeauticianId =
        activeBookingDoc.beauticianAssignments?.[0]?.beauticianId ||
        primaryItem?.assignedBeauticianId ||
        null;

      const [assignedBeauticianAvatar, serviceThumbnail] = await Promise.all([
        assignedBeauticianId ? catalogClients.getBeauticianPhoto(assignedBeauticianId) : null,
        primaryItem?.serviceThumbnail
          ? Promise.resolve(primaryItem.serviceThumbnail)
          : primaryItem?.serviceId
            ? catalogClients.getCatalogThumbnail(primaryItem.serviceId, primaryItem.itemType)
            : Promise.resolve(null),
      ]);

      activeBooking = {
        bookingId: activeBookingDoc._id.toString(),
        bookingNumber: activeBookingDoc.bookingNumber,
        status: activeBookingDoc.status,
        serviceTitle: primaryItem?.serviceName || 'Beauty Service',
        additionalServicesCount: Math.max(0, (activeBookingDoc.items?.length || 1) - 1),
        scheduledDate: activeBookingDoc.scheduledDate,
        scheduledStartTime: activeBookingDoc.scheduledStartTime,
        scheduledEndTime: activeBookingDoc.scheduledEndTime,
        assignedBeauticianName: assignedBeautician,
        assignedBeauticianAvatar: assignedBeauticianAvatar || null,
        imageUrl: assignedBeauticianAvatar || serviceThumbnail || null,
        totalAmount: activeBookingDoc.pricing?.payableAmount || 0,
        address: activeBookingDoc.addressSnapshot?.addressLine1 || activeBookingDoc.addressSnapshot?.city || null,
      };
    }

    // Format Recent Bookings (resolve primary service thumbnail if not already stored on the doc)
    const recentBookings = await Promise.all(
      (recentBookingDocs || []).map(async (doc) => {
        const primaryItem = doc.items?.[0];
        const primaryThumb =
          primaryItem?.serviceThumbnail ||
          (primaryItem?.serviceId ? await catalogClients.getCatalogThumbnail(primaryItem.serviceId, primaryItem.itemType) : null);

        return {
          bookingId: doc._id.toString(),
          bookingNumber: doc.bookingNumber,
          status: doc.status,
          serviceTitle: primaryItem?.serviceName || 'Salon Service',
          imageUrl: primaryThumb || null,
          scheduledDate: doc.scheduledDate,
          totalAmount: doc.pricing?.payableAmount || 0,
          completedAt: doc.updatedAt,
          items: (doc.items || []).map((i, idx) => ({
            serviceId: i.serviceId,
            serviceName: i.serviceName,
            serviceThumbnail: i.serviceThumbnail || (idx === 0 ? primaryThumb : null) || null,
            price: i.unitPrice,
          })),
        };
      }),
    );

    const result = {
      unreadNotificationsCount: unreadCount,
      activeBooking,
      recentBookings,
      meta: {
        userId: uid,
        cachedAt: new Date().toISOString(),
      },
    };

    // 3. Cache for 20 seconds (user personalized, fast changing)
    await bookingCache.set(cacheKey, result, 20);
    return result;
  }

  /**
   * Beautician Home: Upcoming Bookings (Limit 2 default)
   */
  async getBeauticianUpcomingBookings(beauticianId, { limit = 2 } = {}) {
    if (!beauticianId) {
      return { bookings: [], total: 0 };
    }

    const bid = String(beauticianId);
    const parsedLimit = Math.min(10, Math.max(1, Number(limit) || 2));
    const cacheKey = `home:beautician:${bid}:upcoming:${parsedLimit}`;

    // 1. Try Redis cache
    const cached = await bookingCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const todayStr = istToday();
    // Only assignments this beautician still holds (a rejected one stays in the array).
    const mine = {
      beauticianAssignments: {
        $elemMatch: { beauticianId: bid, assignmentStatus: { $ne: ASSIGNMENT_STATUS.REJECTED } },
      },
    };

    const query = {
      $and: [
        mine,
        {
          $or: [
            { status: { $in: LIVE_STATUSES } },
            { status: { $in: SCHEDULED_STATUSES }, scheduledDate: { $gte: todayStr } },
          ],
        },
      ],
    };

    const [rawDocs, total] = await Promise.all([
      BookingModel.find(query)
        .sort({ scheduledDate: 1, scheduledStartTime: 1 })
        .limit(parsedLimit)
        .lean(),
      BookingModel.countDocuments(query),
    ]);
    // Live jobs first, then by schedule.
    const docs = [...rawDocs].sort(
      (a, b) => Number(LIVE_STATUSES.includes(b.status)) - Number(LIVE_STATUSES.includes(a.status)),
    );

    // Deduplicate customer lookups across the upcoming bookings list
    const uniqueOwnerIds = [
      ...new Set(docs.map((b) => String(b.userId || b.accountOwnerId || '')).filter(Boolean)),
    ];
    const customerEntries = await Promise.all(
      uniqueOwnerIds.map(async (uid) => [uid, await catalogClients.getCustomerSummary(uid)]),
    );
    const customerMap = new Map(customerEntries);

    const formatted = (docs || []).map((b) => {
      const myAssignment = (b.beauticianAssignments || []).find((a) => String(a.beauticianId) === bid);
      const primaryItem = b.items?.[0];
      const ownerId = String(b.userId || b.accountOwnerId || '');
      const profile = customerMap.get(ownerId) || null;
      const customer = b.participants?.[0] || {
        name: b.addressSnapshot?.recipientName || 'Client',
        mobileNumber: b.addressSnapshot?.phoneNumber || null,
      };

      const rawParticipantName =
        customer.name && customer.name !== 'Self' && customer.name !== 'User' ? customer.name : null;
      const clientName =
        profile?.name || rawParticipantName || b.addressSnapshot?.recipientName || 'Client';
      const clientAvatar =
        profile?.avatar || customer.avatar || customer.profileImage?.url || null;

      const customerAddress = [
        b.addressSnapshot?.addressLine1,
        b.addressSnapshot?.locality,
        b.addressSnapshot?.city,
      ]
        .filter(Boolean)
        .join(', ');

      return {
        bookingId: b._id.toString(),
        bookingNumber: b.bookingNumber,
        serviceName: primaryItem?.serviceName || 'Service',
        durationMinutes: primaryItem?.durationMinutes || 45,
        price: primaryItem?.unitPrice || b.pricing?.payableAmount || 0,
        status: b.status,
        assignmentStatus: myAssignment?.assignmentStatus || null,
        scheduledDate: b.scheduledDate,
        scheduledStartTime: b.scheduledStartTime || null,
        timeSlot: formatTime(b.scheduledStartTime),
        clientName,
        clientAvatar,
        clientPhone: customer.mobileNumber || null,
        clientAddress: customerAddress || 'Client Location',
        totalItemsCount: b.items?.length || 1,
      };
    });

    const result = {
      bookings: formatted,
      total,
      meta: {
        limit: parsedLimit,
        beauticianId: bid,
      },
    };

    // 3. Cache for 30 seconds
    await bookingCache.set(cacheKey, result, 30);
    return result;
  }

  async invalidateUserSummary(userId) {
    if (userId) {
      await bookingCache.del(`home:user:${String(userId)}:summary`);
    }
  }

  async invalidateBeauticianUpcoming(beauticianId) {
    if (beauticianId) {
      await bookingCache.delByPattern(`home:beautician:${String(beauticianId)}:upcoming:*`);
    }
  }
}

export const bookingHomeService = new BookingHomeService();
export default bookingHomeService;
