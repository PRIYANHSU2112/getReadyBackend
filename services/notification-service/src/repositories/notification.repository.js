import mongoose from 'mongoose';
import { NotificationModel } from '../models/notification.model.js';

export class NotificationRepository {
  async create(data) {
    const doc = new NotificationModel(data);
    return doc.save();
  }

  async findByUserId(userId, { limit = 20, skip = 0, role = '' } = {}) {
    const userObjectId = new mongoose.Types.ObjectId(userId);
    const normalizedRole = String(role || '').toLowerCase();
    const allowedAudiences =
      normalizedRole === 'beautician'
        ? ['BEAUTICIANS', 'ALL_USERS']
        : ['ALL_CUSTOMERS', 'VIP_MEMBERS', 'ALL_USERS'];

    const query = {
      deletedAt: null,
      deletedBy: { $ne: userObjectId },
      $or: [
        { userId: userObjectId },
        { userId: null, audience: { $in: allowedAudiences } },
      ],
    };
    const [docs, total] = await Promise.all([
      NotificationModel.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      NotificationModel.countDocuments(query),
    ]);

    const userIdStr = String(userId);
    const notifications = docs.map((n) => ({
      ...n,
      id: n._id?.toString(),
      read: n.userId
        ? Boolean(n.read)
        : Array.isArray(n.readBy) && n.readBy.some((id) => String(id) === userIdStr),
    }));

    return { notifications, total };
  }

  async markAsRead(id, userId) {
    const notifId = new mongoose.Types.ObjectId(id);
    const userObjectId = new mongoose.Types.ObjectId(userId);

    const direct = await NotificationModel.findOneAndUpdate(
      { _id: notifId, userId: userObjectId, deletedAt: null },
      { read: true },
      { new: true },
    );
    if (direct) return direct;

    return NotificationModel.findOneAndUpdate(
      { _id: notifId, userId: null, deletedAt: null },
      { $addToSet: { readBy: userObjectId } },
      { new: true },
    );
  }

  async markAllAsRead(userId, role = '') {
    const userObjectId = new mongoose.Types.ObjectId(userId);
    const normalizedRole = String(role || '').toLowerCase();
    const allowedAudiences =
      normalizedRole === 'beautician'
        ? ['BEAUTICIANS', 'ALL_USERS']
        : ['ALL_CUSTOMERS', 'VIP_MEMBERS', 'ALL_USERS'];

    const [directRes, broadcastRes] = await Promise.all([
      NotificationModel.updateMany(
        { userId: userObjectId, deletedAt: null, read: { $ne: true } },
        { $set: { read: true } },
      ),
      NotificationModel.updateMany(
        {
          userId: null,
          audience: { $in: allowedAudiences },
          deletedAt: null,
          deletedBy: { $ne: userObjectId },
          readBy: { $ne: userObjectId },
        },
        { $addToSet: { readBy: userObjectId } },
      ),
    ]);

    return {
      modifiedCount: (directRes.modifiedCount || 0) + (broadcastRes.modifiedCount || 0),
    };
  }

  async delete(id, userId) {
    const notifId = new mongoose.Types.ObjectId(id);
    const userObjectId = new mongoose.Types.ObjectId(userId);

    const direct = await NotificationModel.findOneAndUpdate(
      { _id: notifId, userId: userObjectId, deletedAt: null },
      { deletedAt: new Date() },
      { new: true },
    );
    if (direct) return direct;

    return NotificationModel.findOneAndUpdate(
      { _id: notifId, userId: null, deletedAt: null },
      { $addToSet: { deletedBy: userObjectId } },
      { new: true },
    );
  }

  async findAdminWithPagination({ limit = 20, page = 1, channel, audience, read, search } = {}) {
    const safeLimit = Math.max(1, Number(limit) || 20);
    const safePage = Math.max(1, Number(page) || 1);
    const skip = (safePage - 1) * safeLimit;
    const query = { deletedAt: null };

    if (channel && channel !== 'ALL' && channel !== 'all') {
      query.channel = String(channel).toUpperCase();
    }
    if (audience && audience !== 'ALL' && audience !== 'all') {
      const normalizedAudience = String(audience).toUpperCase();
      if (normalizedAudience === 'SINGLE_USER') {
        query.$and = [
          ...(query.$and || []),
          { $or: [{ audience: 'SINGLE_USER' }, { audience: { $exists: false } }, { audience: null }] },
        ];
      } else {
        query.audience = normalizedAudience;
      }
    }
    if (read !== undefined && read !== null && read !== 'ALL' && read !== 'all') {
      query.read = read === 'true' || read === true;
    }
    if (search && search.trim()) {
      const regex = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      query.$or = [{ title: regex }, { body: regex }, { audience: regex }];
    }

    const [items, total] = await Promise.all([
      NotificationModel.find(query).sort({ createdAt: -1 }).skip(skip).limit(safeLimit).lean(),
      NotificationModel.countDocuments(query),
    ]);

    const formattedItems = items.map((n) => ({
      ...n,
      id: n._id?.toString(),
      status: n.deliveryStatus || 'SENT',
      deliveryStatus: n.deliveryStatus || 'SENT',
      deliveryError: n.deliveryError || null,
      retryCount: n.retryCount ?? 0,
      lastAttemptAt: n.lastAttemptAt || n.createdAt || null,
      recipientCount: n.recipientCount ?? 0,
      deliveredCount: n.deliveredCount ?? 0,
    }));

    return {
      items: formattedItems,
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit) || 1,
    };
  }

  async updateById(id, updates) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    const allowed = {};
    if (updates.title !== undefined) allowed.title = updates.title;
    if (updates.body !== undefined) allowed.body = updates.body;
    if (updates.channel !== undefined) allowed.channel = String(updates.channel).toUpperCase();
    if (updates.audience !== undefined) allowed.audience = String(updates.audience).toUpperCase();
    if (updates.data !== undefined) allowed.data = updates.data;

    const updated = await NotificationModel.findOneAndUpdate(
      { _id: new mongoose.Types.ObjectId(id), deletedAt: null },
      { $set: allowed },
      { new: true },
    ).lean();

    if (!updated) return null;
    return {
      ...updated,
      id: updated._id?.toString(),
      status: 'SENT',
    };
  }

  async deleteById(id) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return NotificationModel.findOneAndUpdate(
      { _id: new mongoose.Types.ObjectId(id), deletedAt: null },
      { $set: { deletedAt: new Date() } },
      { new: true },
    ).lean();
  }

  async findById(id) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    return NotificationModel.findOne({ _id: new mongoose.Types.ObjectId(id), deletedAt: null }).lean();
  }

  async updateDeliveryStatus(id, { deliveryStatus, deliveryError = null, incrementRetry = false } = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    const update = {
      $set: {
        deliveryStatus,
        deliveryError,
        lastAttemptAt: new Date(),
      },
    };
    if (incrementRetry) {
      update.$inc = { retryCount: 1 };
    }
    return NotificationModel.findByIdAndUpdate(id, update, { new: true }).lean();
  }

  async getAdminStats() {
    const [stats] = await NotificationModel.aggregate([
      { $match: { deletedAt: null } },
      {
        $facet: {
          total: [{ $count: 'count' }],
          inApp: [{ $match: { channel: 'IN_APP' } }, { $count: 'count' }],
          push: [{ $match: { channel: 'PUSH' } }, { $count: 'count' }],
          unread: [{ $match: { read: false } }, { $count: 'count' }],
          delivered: [{ $group: { _id: null, sum: { $sum: '$deliveredCount' } } }],
        },
      },
    ]);

    return {
      totalSent: stats?.total?.[0]?.count || 0,
      inAppCount: stats?.inApp?.[0]?.count || 0,
      pushCount: stats?.push?.[0]?.count || 0,
      unreadCount: stats?.unread?.[0]?.count || 0,
      totalDelivered: stats?.delivered?.[0]?.sum || stats?.total?.[0]?.count || 0,
    };
  }
}

