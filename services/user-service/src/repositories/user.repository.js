import mongoose from 'mongoose';
import { UserModel } from '../models/user.model.js';

export class UserRepository {
  async create(data) {
    return UserModel.create(data);
  }

  async findById(id) {
    return UserModel.findById(id);
  }

  async findActiveById(id) {
    return UserModel.findOne({ _id: id, isActive: true, deletedAt: null });
  }

  async findByEmail(email, { includePassword = false, includeDeleted = false, lean = true } = {}) {
    if (!email || typeof email !== 'string') return null;
    let q = UserModel.findOne({
      email: new RegExp(`^${email.trim()}$`, 'i'),
      ...(includeDeleted ? {} : { deletedAt: null }),
    });
    if (includePassword) q = q.select('+password');
    return lean ? q.lean().exec() : q.exec();
  }

  async findByPhone(phone, { role = null, includeDeleted = false, lean = true } = {}) {
    if (!phone || typeof phone !== 'string') return null;
    const filter = {
      phone: phone.trim(),
      ...(role ? { role: role.toLowerCase() } : {}),
      ...(includeDeleted ? {} : { deletedAt: null }),
    };
    const q = UserModel.findOne(filter);
    return lean ? q.lean().exec() : q.exec();
  }

  async findForBan({ phone, email, role = null } = {}) {
    const orConditions = [];
    if (phone && typeof phone === 'string' && phone.trim()) {
      const raw = phone.trim();
      const digits = raw.replace(/\D/g, '');
      const last10 = digits.length >= 10 ? digits.slice(-10) : digits;
      const phoneVariants = Array.from(
        new Set([raw, digits, last10, `+91${last10}`, `91${last10}`].filter(Boolean)),
      );
      orConditions.push({ phone: { $in: phoneVariants } });
    }
    if (email && typeof email === 'string' && email.trim()) {
      const escaped = email.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      orConditions.push({ email: new RegExp(`^${escaped}$`, 'i') });
    }
    if (orConditions.length === 0) return null;

    const filter = {
      ...(role ? { role: role.toLowerCase() } : {}),
      ...(orConditions.length === 1 ? orConditions[0] : { $or: orConditions }),
    };
    return UserModel.findOne(filter).exec();
  }

  async findByReferralCode(code) {
    return UserModel.findOne({ referralCode: code.toUpperCase(), deletedAt: null }).lean();
  }

  async updateById(id, payload) {
    return UserModel.findByIdAndUpdate(id, { $set: payload }, { new: true, runValidators: true });
  }

  async softDelete(id) {
    return UserModel.findByIdAndUpdate(id, { $set: { deletedAt: new Date(), isActive: false } }, { new: true });
  }

  async countActive(filter = {}) {
    return UserModel.countDocuments({ ...filter, isActive: true, deletedAt: null });
  }

  async searchAndCount(filter = {}, { skip = 0, limit = 10, sort = '-createdAt' } = {}) {
    const [items, total] = await Promise.all([
      UserModel.find(filter).sort(sort).skip(skip).limit(limit).lean().exec(),
      UserModel.countDocuments(filter),
    ]);
    return { items, total };
  }

  async getAdminStats({ startDate, endDate } = {}) {
    const matchPeriod = {};
    if (startDate || endDate) {
      matchPeriod.createdAt = {};
      if (startDate) matchPeriod.createdAt.$gte = new Date(startDate);
      if (endDate) matchPeriod.createdAt.$lte = new Date(endDate);
    }

    const [facetResults] = await UserModel.aggregate([
      {
        $facet: {
          totalUsers: [
            { $match: { deletedAt: null } },
            { $count: 'count' },
          ],
          activeUsers: [
            { $match: { isActive: true, deletedAt: null } },
            { $count: 'count' },
          ],
          periodNewUsers: [
            { $match: { deletedAt: null, ...matchPeriod } },
            { $count: 'count' },
          ],
          membershipUsers: [
            {
              $match: {
                deletedAt: null,
                $or: [
                  { membershipTier: { $exists: true, $nin: [null, '', 'STANDARD', 'Standard User'] } },
                  { isMember: true },
                ],
              },
            },
            { $count: 'count' },
          ],
          inactiveUsers: [
            { $match: { isActive: false, deletedAt: null } },
            { $count: 'count' },
          ],
        },
      },
    ]);

    return {
      totalCustomers: facetResults.totalUsers[0]?.count || 0,
      activeCustomers: facetResults.activeUsers[0]?.count || 0,
      newCustomersThisPeriod: facetResults.periodNewUsers[0]?.count || 0,
      membershipHolders: facetResults.membershipUsers[0]?.count || 0,
      blockedAccounts: facetResults.inactiveUsers[0]?.count || 0,
    };
  }

  async findReferralsBy(referrerId, { page = 1, limit = 20 } = {}) {
    const pageNum = Math.max(1, parseInt(page || '1', 10));
    const limitNum = Math.min(Math.max(1, parseInt(limit || '20', 10)), 50);
    const filter = { referredBy: referrerId, deletedAt: null };
    const [items, total] = await Promise.all([
      UserModel.find(filter, { name: 1, status: 1, createdAt: 1, referralReward: 1 })
        .sort({ createdAt: -1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .lean(),
      UserModel.countDocuments(filter),
    ]);
    return {
      items: items.map((u) => ({
        id: u._id,
        name: String(u.name || 'Friend').split(' ')[0],
        joinedAt: u.createdAt,
        status: u.status === 'ACTIVE' ? 'JOINED' : 'PENDING',
        // PENDING until the friend's first eligible booking completes and the reward is paid.
        rewardStatus: u.referralReward?.status === 'CREDITED' ? 'CREDITED' : 'PENDING',
        rewardAmount: u.referralReward?.referrerAmount ?? null,
        rewardedAt: u.referralReward?.creditedAt ?? null,
      })),
      meta: { page: pageNum, limit: limitNum, total, totalPages: Math.ceil(total / limitNum) },
    };
  }

  async findReferrals({ page = 1, limit = 20, search } = {}) {
    const pageNum = parseInt(page || '1', 10);
    const limitNum = Math.min(parseInt(limit || '20', 10), 100);
    const skip = (pageNum - 1) * limitNum;
    const filter = { referredBy: { $ne: null }, deletedAt: null };

    const [items, total] = await Promise.all([
      UserModel.find(filter)
        .populate('referredBy', 'name phone email referralCode')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      UserModel.countDocuments(filter),
    ]);

    const formatted = items.map((user) => ({
      _id: user._id,
      id: user._id,
      referralCode: user.referredBy?.referralCode || '—',
      referrerName: user.referredBy?.name || 'Customer',
      referrerPhone: user.referredBy?.phone || '—',
      refereeName: user.name || 'New Customer',
      refereePhone: user.phone || '—',
      rewardAmount: user.referralReward?.referrerAmount ?? null,
      refereeRewardAmount: user.referralReward?.refereeAmount ?? null,
      status: user.referralReward?.status === 'CREDITED'
        ? 'COMPLETED'
        : user.referralReward ? 'PROCESSING' : 'PENDING_FIRST_BOOKING',
      bookingId: user.referralReward?.bookingId ?? null,
      rewardedAt: user.referralReward?.creditedAt ?? null,
      createdAt: user.createdAt,
    }));

    return { items: formatted, meta: { page: pageNum, limit: limitNum, total, totalPages: Math.ceil(total / limitNum) } };
  }

  /**
   * Claims the referral reward for a referred user's booking, at most once per user (atomic).
   * A replay for the same booking returns the existing claim; another booking gets null.
   */
  async claimReferralReward(refereeId, bookingId, { referrerAmount, refereeAmount }) {
    const claimed = await UserModel.findOneAndUpdate(
      { _id: refereeId, referredBy: { $ne: null }, referralReward: null, deletedAt: null },
      { $set: { referralReward: { status: 'CLAIMED', bookingId: String(bookingId), referrerAmount, refereeAmount, claimedAt: new Date() } } },
      { new: true, projection: { referredBy: 1, referralReward: 1 } },
    ).lean();
    if (claimed) return claimed;
    return UserModel.findOne(
      { _id: refereeId, 'referralReward.bookingId': String(bookingId) },
      { referredBy: 1, referralReward: 1 },
    ).lean();
  }

  async markReferralRewardCredited(refereeId) {
    return UserModel.findOneAndUpdate(
      { _id: refereeId, 'referralReward.status': 'CLAIMED' },
      { $set: { 'referralReward.status': 'CREDITED', 'referralReward.creditedAt': new Date() } },
      { new: true },
    ).lean();
  }

  /** Invited / successful / earned, for one referrer or (no id) the whole programme. */
  async referralStats(referrerId = null) {
    const match = { referredBy: referrerId ? new mongoose.Types.ObjectId(String(referrerId)) : { $ne: null }, deletedAt: null };
    const [row] = await UserModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          invited: { $sum: 1 },
          successful: { $sum: { $cond: [{ $eq: ['$referralReward.status', 'CREDITED'] }, 1, 0] } },
          referrerEarnings: {
            $sum: { $cond: [{ $eq: ['$referralReward.status', 'CREDITED'] }, '$referralReward.referrerAmount', 0] },
          },
          refereeRewards: {
            $sum: { $cond: [{ $eq: ['$referralReward.status', 'CREDITED'] }, '$referralReward.refereeAmount', 0] },
          },
        },
      },
    ]);
    return {
      invited: row?.invited ?? 0,
      successful: row?.successful ?? 0,
      pending: (row?.invited ?? 0) - (row?.successful ?? 0),
      referrerEarnings: row?.referrerEarnings ?? 0,
      refereeRewards: row?.refereeRewards ?? 0,
    };
  }
}
