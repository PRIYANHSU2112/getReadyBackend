import mongoose from 'mongoose';
import { BeauticianProfileModel } from '../models/beautician.models.js';
import { AttendanceModel } from '../models/hrm.models.js';
import { beauticianCache } from '../cache/beautician.cache.js';
import { logger } from '@getready/logger';

export class BeauticianHomeService {
  /**
   * Ultra-fast Beautician Home Summary: < 50ms with Redis, < 200ms DB
   */
  async getSummary(beauticianId) {
    if (!beauticianId) {
      return {
        todayEarnings: 0,
        monthlyEarnings: 0,
        todayBookingsCount: 0,
        completedBookingsToday: 0,
        pendingBookingsToday: 0,
        rating: 5.0,
        ratingCount: 0,
        dutyStatus: 'offline',
        attendanceStatus: 'OFFLINE',
      };
    }

    const bid = String(beauticianId);
    const cacheKey = `home:beautician:${bid}:summary`;

    // 1. Try Redis cache
    const cached = await beauticianCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    // 2. Query Profile and Collections concurrently
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayStr = startOfToday.toISOString().split('T')[0];

    const profilePromise = BeauticianProfileModel.findOne({
      $or: [{ userId: bid }, { _id: mongoose.isValidObjectId(bid) ? new mongoose.Types.ObjectId(bid) : null }],
    }).lean();

    // Query bookings collection if connected
    let todayBookingsCount = 0;
    let completedBookingsToday = 0;
    let pendingBookingsToday = 0;
    let completedBookingsTotal = 0;
    let todayEarnings = 0;
    let monthlyEarnings = 0;
    let reviewRatingAvg = 0;
    let reviewRatingCount = 0;

    const profile = await profilePromise;
    const idCandidates = [bid];
    if (profile?._id) idCandidates.push(String(profile._id));
    const assignmentOr = [
      { 'beauticianAssignments.beauticianId': { $in: idCandidates } },
      { 'items.assignedBeauticianId': { $in: idCandidates } },
    ];

    try {
      const db = mongoose.connection.db;
      if (db) {
        const startOfMonth = new Date(startOfToday.getFullYear(), startOfToday.getMonth(), 1);
        const bookingsColl = db.collection('bookings');
        const [todayDocs, completedDocs, totalCompletedCount] = await Promise.all([
          bookingsColl
            .find({
              $or: assignmentOr,
              scheduledDate: todayStr,
              status: { $ne: 'CANCELLED' },
            })
            .toArray(),

          bookingsColl
            .find({
              $or: assignmentOr,
              scheduledDate: todayStr,
              status: 'COMPLETED',
            })
            .toArray(),

          bookingsColl.countDocuments({
            $or: assignmentOr,
            status: 'COMPLETED',
          }),
        ]);

        todayBookingsCount = todayDocs.length;
        completedBookingsToday = completedDocs.length;
        pendingBookingsToday = Math.max(0, todayBookingsCount - completedBookingsToday);
        completedBookingsTotal = totalCompletedCount;

        // Wallet transactions use Mongoose's default pluralized collection 'wallettransactions'.
        const walletTxColl = db.collection('wallettransactions');
        const [todayTxDocs, monthTxDocs] = await Promise.all([
          walletTxColl
            .find({
              userId: bid,
              category: 'SERVICE_EARNING',
              createdAt: { $gte: startOfToday },
            })
            .toArray(),
          walletTxColl
            .find({
              userId: bid,
              category: 'SERVICE_EARNING',
              createdAt: { $gte: startOfMonth },
            })
            .toArray(),
        ]);

        todayEarnings = todayTxDocs.reduce((acc, tx) => acc + Math.abs(tx.amount || 0), 0);
        const txMonthlyEarnings = monthTxDocs.reduce((acc, tx) => acc + Math.abs(tx.amount || 0), 0);

        // Read the BEAUTICIAN wallet specifically (not a customer wallet sharing the same userId).
        const walletsColl = db.collection('wallets');
        const walletDoc = await walletsColl.findOne({ userId: bid, walletType: 'BEAUTICIAN' });
        monthlyEarnings = walletDoc?.currentMonthEarnings || txMonthlyEarnings || 0;

        // Aggregate real reviews for this beautician from content-service's reviews collection.
        const reviewIdCandidates = [
          ...idCandidates,
          ...idCandidates.filter((v) => mongoose.isValidObjectId(v)).map((v) => new mongoose.Types.ObjectId(v)),
        ];
        const reviewsColl = db.collection('reviews');
        const [revAgg] = await reviewsColl
          .aggregate([
            {
              $match: {
                beauticianId: { $in: reviewIdCandidates },
                status: { $in: ['APPROVED', 'ACTIVE'] },
              },
            },
            {
              $group: {
                _id: null,
                avg: { $avg: '$rating' },
                count: { $sum: 1 },
              },
            },
          ])
          .toArray();
        if (revAgg && revAgg.count > 0) {
          reviewRatingAvg = Number(revAgg.avg.toFixed(1));
          reviewRatingCount = revAgg.count;
        }
      }
    } catch (err) {
      logger.warn({ err: err.message, bid }, 'Notice: Cross-collection aggregation fallback in BeauticianHomeService');
    }

    const profileRatingCount = profile?.ratingCount || 0;
    const ratingCount = reviewRatingCount > 0 ? reviewRatingCount : profileRatingCount;
    const rating =
      reviewRatingCount > 0
        ? reviewRatingAvg
        : profileRatingCount > 0
          ? profile.ratingAvg || 0
          : 0;
    const isOnline = profile?.operationalStatus === 'ONLINE';
    const finalMonthlyEarnings = monthlyEarnings || profile?.monthlyEarnings || 0;
    const finalCompletedTotal = Math.max(completedBookingsTotal, profile?.completedBookingsCount || 0);
    const performanceScore =
      ratingCount > 0
        ? Math.round((rating / 5) * 70 + Math.min(finalCompletedTotal / 200, 1) * 30)
        : null;

    const summary = {
      todayEarnings,
      monthlyEarnings: finalMonthlyEarnings,
      todayBookingsCount,
      completedBookingsToday,
      pendingBookingsToday,
      completedBookingsTotal: finalCompletedTotal,
      rating,
      ratingCount,
      performanceScore,
      dutyStatus: isOnline ? 'online' : 'offline',
      attendanceStatus: isOnline ? 'PRESENT' : 'OFFLINE',
      meta: {
        beauticianId: bid,
        cachedAt: new Date().toISOString(),
      },
    };

    // 3. Cache in Redis for 30 seconds
    await beauticianCache.set(cacheKey, summary, 30);
    return summary;
  }

  /**
   * Beautician Active Services (Limit 4 default)
   */
  async getServices(beauticianId, { limit = 4 } = {}) {
    const bid = String(beauticianId || '');
    const parsedLimit = Math.min(20, Math.max(1, Number(limit) || 4));
    const cacheKey = `home:beautician:${bid}:services:${parsedLimit}`;

    // 1. Try Redis cache
    const cached = await beauticianCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    // 2. Fetch Beautician Profile for eligibleServiceIds
    let eligibleIds = [];
    if (bid) {
      const profile = await BeauticianProfileModel.findOne({
        $or: [{ userId: bid }, { _id: mongoose.isValidObjectId(bid) ? new mongoose.Types.ObjectId(bid) : null }],
      })
        .select('eligibleServiceIds')
        .lean();

      eligibleIds = profile?.eligibleServiceIds || [];
    }

    // 3. Query services collection
    let services = [];
    try {
      const db = mongoose.connection.db;
      if (db) {
        const servicesColl = db.collection('services');
        const query = {
          isActive: true,
          status: 'APPROVED',
          deletedAt: null,
        };

        // Only this beautician's own services plus the ones admin made them eligible for —
        // never the whole catalog (previously an empty eligibility list returned everything).
        const objectIds = eligibleIds.filter((id) => mongoose.isValidObjectId(id)).map((id) => new mongoose.Types.ObjectId(id));
        query.$or = [{ createdByBeauticianId: bid }, ...(objectIds.length ? [{ _id: { $in: objectIds } }] : [])];

        const rawServices = await servicesColl
          .find(query)
          .sort({ displayOrder: 1, ratingAvg: -1 })
          .limit(parsedLimit)
          .toArray();

        services = rawServices.map((s) => ({
          id: s._id.toString(),
          title: s.name,
          slug: s.slug,
          price: s.discountedPrice || s.price,
          originalPrice: s.price,
          discount:
            s.discountedPrice && s.price > s.discountedPrice
              ? `${Math.round(((s.price - s.discountedPrice) / s.price) * 100)}% OFF`
              : null,
          duration: `${s.durationMinMinutes || 30}-${s.durationMaxMinutes || 45} mins`,
          rating: (s.ratingCount || 0) > 0 ? (s.ratingAvg ?? 0) : 0,
          ratingCount: s.ratingCount || 0,
          thumbnail: s.thumbnail?.url || s.images?.[0]?.url || null,
          categoryName: s.categoryName || null,
        }));
      }
    } catch (err) {
      logger.warn({ err: err.message }, 'Failed to fetch beautician services from database');
    }

    const result = {
      services,
      total: services.length,
      meta: {
        limit: parsedLimit,
        beauticianId: bid,
      },
    };

    // 4. Short cache so approvals / on-off toggles show up on the home screen quickly.
    await beauticianCache.set(cacheKey, result, 60);
    return result;
  }

  /**
   * Duty / Availability Toggle Mutation
   */
  async updateDutyStatus(beauticianId, { dutyStatus, isAvailable }) {
    const bid = String(beauticianId);
    let newStatus = 'OFFLINE';
    let availableFlag = false;

    if (dutyStatus) {
      const clean = String(dutyStatus).toUpperCase();
      newStatus = clean === 'ONLINE' ? 'ONLINE' : 'OFFLINE';
      availableFlag = newStatus === 'ONLINE';
    } else if (typeof isAvailable === 'boolean') {
      availableFlag = isAvailable;
      newStatus = isAvailable ? 'ONLINE' : 'OFFLINE';
    }

    const updated = await BeauticianProfileModel.findOneAndUpdate(
      { $or: [{ userId: bid }, { _id: mongoose.isValidObjectId(bid) ? new mongoose.Types.ObjectId(bid) : null }] },
      {
        operationalStatus: newStatus,
        isAvailable: availableFlag,
      },
      { new: true, runValidators: true },
    );

    // Sync with Attendance record
    try {
      const todayStr = new Date().toISOString().split('T')[0];
      if (updated?._id) {
        if (newStatus === 'ONLINE') {
          await AttendanceModel.findOneAndUpdate(
            { beauticianProfileId: updated._id, date: todayStr },
            {
              $setOnInsert: {
                beauticianProfileId: updated._id,
                userId: updated.userId || bid,
                date: todayStr,
                punchIn: new Date(),
                status: 'PRESENT',
                source: 'DUTY_TOGGLE',
              },
            },
            { upsert: true, new: true }
          );
        } else if (newStatus === 'OFFLINE') {
          const att = await AttendanceModel.findOne({ beauticianProfileId: updated._id, date: todayStr });
          if (att && att.punchIn && !att.punchOut) {
            const now = new Date();
            const hours = Number((Math.max(0, now.getTime() - new Date(att.punchIn).getTime()) / (1000 * 60 * 60)).toFixed(2));
            await AttendanceModel.updateOne(
              { _id: att._id },
              {
                $set: {
                  punchOut: now,
                  totalHoursWorked: hours,
                  status: hours >= 4 ? 'PRESENT' : 'HALF_DAY',
                },
              }
            );
          }
        }
      }
    } catch (e) {
      logger.warn({ err: e.message }, 'Failed to record attendance on duty toggle');
    }

    // Invalidate Redis caches immediately
    await beauticianCache.del(`home:beautician:${bid}:summary`);
    await beauticianCache.delByPattern(`home:beautician:${bid}:*`);

    logger.info({ beauticianId: bid, operationalStatus: newStatus }, 'Beautician duty status updated');

    return {
      dutyStatus: newStatus.toLowerCase(),
      isAvailable: availableFlag,
      operationalStatus: newStatus,
      updatedAt: updated?.updatedAt || new Date(),
    };
  }
}

export const beauticianHomeService = new BeauticianHomeService();
export default beauticianHomeService;
