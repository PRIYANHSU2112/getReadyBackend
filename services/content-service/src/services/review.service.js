import mongoose from 'mongoose';
import { AppError, ErrorCodes, HttpStatus, NotFoundError, ValidationError } from '@getready/errors';

export class ReviewService {
  constructor(reviewRepo, eventPublisher = null, bookingClient = null) {
    this.bookingClient = bookingClient;
    this.reviewRepo = reviewRepo;
    this.eventPublisher = eventPublisher;
  }

  async list(query = {}) {
    const page = parseInt(query.page || '1', 10);
    const limit = Math.min(parseInt(query.limit || '25', 10), 100);
    const filter = {};

    if (query.status && query.status !== 'all' && query.status !== 'ALL') {
      filter.status = query.status.toUpperCase();
    }
    if (query.rating) {
      filter.rating = Number(query.rating);
    }
    // Per-service / per-beautician / per-booking reviews.
    for (const key of ['serviceId', 'beauticianId', 'bookingId']) {
      if (query[key] && mongoose.Types.ObjectId.isValid(query[key])) {
        filter[key] = new mongoose.Types.ObjectId(query[key]);
      }
    }
    if (query.search && query.search.trim()) {
      // Escape user input: it is matched literally, never as a pattern.
      const regex = new RegExp(query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ title: regex }, { comment: regex }, { serviceName: regex }];
    }

    return this.reviewRepo.findWithPagination({
      filter,
      page,
      limit,
      sortBy: query.sortBy || 'createdAt',
      sortOrder: query.sortOrder || 'desc',
    });
  }

  async getById(id) {
    const review = await this.reviewRepo.findById(id);
    if (!review) throw new NotFoundError('Review not found');
    return review;
  }

  async getForCustomerBooking(userId, bookingId, serviceId) {
    return this.reviewRepo.findOneByCustomerBookingService(userId, bookingId, serviceId);
  }

  /**
   * S12: a customer review is tied to the caller, a COMPLETED booking they own and a service on it;
   * one review per booking and service, held for moderation.
   */
  async createForCustomer(userId, { bookingId, serviceId, rating, comment = null, title = null }) {
    if (!this.bookingClient) throw new ValidationError('Reviews are not available right now');
    const booking = await this.bookingClient.getOwnedBooking(bookingId, userId);
    if (booking?.status !== 'COMPLETED') {
      throw new AppError('You can review a service after it is completed', HttpStatus.CONFLICT, 'BOOKING_NOT_COMPLETED');
    }
    const item = (booking.items ?? []).find((i) => String(i.serviceId) === String(serviceId));
    if (!item) {
      throw new AppError('That service is not part of this booking', HttpStatus.BAD_REQUEST, ErrorCodes.VALIDATION_ERROR);
    }
    const beauticianId = item.assignedBeauticianId ?? booking.beauticianAssignments?.[0]?.beauticianId ?? null;
    const asObjectId = (value) => (value && mongoose.Types.ObjectId.isValid(value) ? new mongoose.Types.ObjectId(value) : null);
    try {
      return await this.reviewRepo.create({
        userId: asObjectId(userId),
        userName: String(booking.participants?.[0]?.name || 'Customer').split(' ')[0],
        bookingId: asObjectId(bookingId),
        serviceId: asObjectId(serviceId),
        beauticianId: asObjectId(beauticianId),
        serviceName: item.serviceName || 'Beauty Care Service',
        title,
        comment,
        rating: Number(rating),
        status: 'PENDING',
      });
    } catch (err) {
      if (err?.code === 11000) {
        throw new AppError('You have already reviewed this service', HttpStatus.CONFLICT, 'REVIEW_ALREADY_EXISTS');
      }
      throw err;
    }
  }

  async create(data) {
    const rating = Number(data.rating || 5);
    const title = data.title || data.name || `${rating}★ Review`;

    const review = await this.reviewRepo.create({
      title,
      comment: data.comment || data.description || null,
      rating,
      serviceName: data.service || data.serviceName || 'Beauty Care Service',
      userName: data.userName || 'Customer',
      status: (data.status || 'APPROVED').toUpperCase(),
      serviceId: data.serviceId && mongoose.Types.ObjectId.isValid(data.serviceId) ? new mongoose.Types.ObjectId(data.serviceId) : null,
      beauticianId: data.beauticianId && mongoose.Types.ObjectId.isValid(data.beauticianId) ? new mongoose.Types.ObjectId(data.beauticianId) : null,
    });
    if (['APPROVED', 'ACTIVE'].includes(review.status)) {
      await this.syncRatingAggregates({ serviceId: review.serviceId, beauticianId: review.beauticianId });
    }
    return review;
  }

  async update(id, data) {
    const payload = { ...data };
    if (data.name && !data.title) payload.title = data.name;
    if (data.rating) payload.rating = Number(data.rating);
    if (data.status) payload.status = data.status.toUpperCase();

    const review = await this.reviewRepo.update(id, payload);
    if (!review) throw new NotFoundError('Review not found');
    await this.syncRatingAggregates({ serviceId: review.serviceId, beauticianId: review.beauticianId });
    return review;
  }

  async delete(id) {
    const review = await this.reviewRepo.delete(id);
    if (!review) throw new NotFoundError('Review not found');
    await this.syncRatingAggregates({ serviceId: review.serviceId, beauticianId: review.beauticianId });
    return { id, deleted: true };
  }

  /**
   * Keep Service, Package, and Beautician ratingAvg / ratingCount in sync
   * whenever a review is approved, rejected, edited, or deleted.
   */
  async syncRatingAggregates({ serviceId, beauticianId } = {}) {
    try {
      const db = mongoose.connection?.db;
      if (!db) return;

      const reviewsColl = db.collection('reviews');

      if (serviceId && mongoose.Types.ObjectId.isValid(String(serviceId))) {
        const sid = new mongoose.Types.ObjectId(String(serviceId));
        const [agg] = await reviewsColl
          .aggregate([
            { $match: { serviceId: sid, status: { $in: ['APPROVED', 'ACTIVE'] } } },
            { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
          ])
          .toArray();
        const ratingCount = agg?.count || 0;
        const ratingAvg = ratingCount > 0 && agg?.avg != null ? Math.round(agg.avg * 10) / 10 : 0;
        await Promise.all([
          db.collection('services').updateOne({ _id: sid }, { $set: { ratingAvg, ratingCount } }),
          db.collection('packages').updateOne({ _id: sid }, { $set: { ratingAvg, ratingCount } }),
        ]);
      }

      if (beauticianId) {
        const bidStr = String(beauticianId);
        const bidObj = mongoose.Types.ObjectId.isValid(bidStr) ? new mongoose.Types.ObjectId(bidStr) : null;
        const beauticiansColl = db.collection('beauticians');
        const beauticianQuery = bidObj
          ? { $or: [{ _id: bidObj }, { userId: bidStr }, { userId: bidObj }] }
          : { userId: bidStr };
        const beauticianDoc = await beauticiansColl.findOne(beauticianQuery, { projection: { _id: 1, userId: 1 } });

        const idCandidates = [bidStr];
        if (bidObj) idCandidates.push(bidObj);
        if (beauticianDoc?._id) {
          idCandidates.push(beauticianDoc._id, String(beauticianDoc._id));
        }
        if (beauticianDoc?.userId) {
          idCandidates.push(beauticianDoc.userId, String(beauticianDoc.userId));
          if (mongoose.Types.ObjectId.isValid(String(beauticianDoc.userId))) {
            idCandidates.push(new mongoose.Types.ObjectId(String(beauticianDoc.userId)));
          }
        }

        const [agg] = await reviewsColl
          .aggregate([
            { $match: { beauticianId: { $in: idCandidates }, status: { $in: ['APPROVED', 'ACTIVE'] } } },
            { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
          ])
          .toArray();
        const ratingCount = agg?.count || 0;
        const ratingAvg = ratingCount > 0 && agg?.avg != null ? Math.round(agg.avg * 10) / 10 : 0;
        if (beauticianDoc?._id) {
          await beauticiansColl.updateOne({ _id: beauticianDoc._id }, { $set: { ratingAvg, ratingCount } });
        }
      }
    } catch {
      // Non-fatal: review persistence already succeeded.
    }
  }

  async getAdminStats(query = {}) {
    let startDate = query.startDate;
    let endDate = query.endDate;

    if (query.period && !startDate) {
      const now = new Date();
      if (query.period === 'today') {
        startDate = new Date(now.setHours(0, 0, 0, 0)).toISOString();
      } else if (query.period === 'week') {
        const d = new Date();
        d.setDate(d.getDate() - 7);
        startDate = d.toISOString();
      } else if (query.period === 'month') {
        const d = new Date();
        d.setDate(d.getDate() - 30);
        startDate = d.toISOString();
      }
    }

    return this.reviewRepo.getAdminStats({
      startDate,
      endDate,
      serviceId: query.serviceId,
      beauticianId: query.beauticianId,
    });
  }
}
