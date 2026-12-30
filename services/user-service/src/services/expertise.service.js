import { AppError, HttpStatus } from '@getready/errors';
import { ExpertiseConfig, BeauticianExpertise } from '../models/expertise.model.js';
import User from '../models/user.model.js';

export class ExpertiseService {
  async getOrCreateConfig() {
    let config = await ExpertiseConfig.findOne({ key: 'default' }).lean();
    if (!config) {
      const created = await ExpertiseConfig.create({ key: 'default' });
      config = created.toObject();
    }
    return config;
  }

  async getMyExpertise(userId) {
    if (!userId) {
      throw new AppError('User ID is required', HttpStatus.UNAUTHORIZED);
    }

    const [config, user] = await Promise.all([
      this.getOrCreateConfig(),
      User.findById(userId).select('name profileImage').lean(),
    ]);

    if (!user) {
      throw new AppError('User not found', HttpStatus.NOT_FOUND);
    }

    let myExpertise = await BeauticianExpertise.findOne({ userId }).lean();
    if (!myExpertise) {
      const created = await BeauticianExpertise.create({
        userId,
        currentLevel: 1,
        currentTier: 'Beginner',
        points: 0,
        monthlyEarnings: 0,
        fiveStarRatingsCount: 0,
      });
      myExpertise = created.toObject();
    }

    // Earnings Boost calculation
    const boostCfg = config.earningsBoost || {
      enabled: true,
      title: 'Earnings Boost!',
      goalAmount: 15000,
      bonusCommissionPercent: 5,
    };
    const goalAmount = Math.max(0, Number(boostCfg.goalAmount) || 0);
    const currentEarnings = Math.max(0, Number(myExpertise.monthlyEarnings) || 0);
    const remainingAmount = Math.max(0, goalAmount - currentEarnings);
    const progressPercent = goalAmount > 0 ? Math.min(100, Math.round((currentEarnings / goalAmount) * 100)) : 0;

    const earningsBoost = {
      enabled: boostCfg.enabled !== false,
      title: boostCfg.title || 'Earnings Boost!',
      currentEarnings,
      goalAmount,
      bonusCommissionPercent: Number(boostCfg.bonusCommissionPercent) || 5,
      remainingAmount,
      progressPercent,
      subtitle:
        remainingAmount > 0
          ? `Only ₹${remainingAmount.toLocaleString('en-IN')} more to unlock ${boostCfg.bonusCommissionPercent}% extra commission this month.`
          : `Congratulations! You unlocked ${boostCfg.bonusCommissionPercent}% extra commission this month.`,
    };

    // Career Journey levels
    const sortedLevels = [...(config.levels || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const careerJourney = sortedLevels.map((lvl) => {
      const isCurrent =
        lvl.title.toLowerCase() === (myExpertise.currentTier || '').toLowerCase() ||
        lvl.levelNumber === myExpertise.currentLevel;
      const isCompleted = !isCurrent && myExpertise.currentLevel >= lvl.unlockLevel && lvl.unlockLevel > 0;
      const ratingsNeeded = Math.max(
        0,
        (lvl.requiredFiveStarRatings || 0) - (myExpertise.fiveStarRatingsCount || 0),
      );

      let subtitle = `Unlocked at Level ${lvl.unlockLevel}`;
      if (isCurrent) {
        subtitle =
          ratingsNeeded > 0
            ? `Current Level • ${ratingsNeeded} more 5-star ratings needed`
            : 'Current Level • Target achieved';
      }

      return {
        levelNumber: lvl.levelNumber,
        title: lvl.title,
        unlockLevel: lvl.unlockLevel,
        status: isCurrent ? 'current' : isCompleted ? 'completed' : 'locked',
        subtitle,
      };
    });

    // Top Performers leaderboard
    const topDocs = await BeauticianExpertise.find({})
      .sort({ points: -1, updatedAt: 1 })
      .limit(3)
      .populate('userId', 'name profileImage')
      .lean();

    const topPerformers = topDocs.map((doc, idx) => ({
      rank: idx + 1,
      userId: doc.userId?._id?.toString() || doc.userId?.toString(),
      name: doc.userId?.name || 'Beautician',
      avatarUrl: doc.userId?.profileImage?.url || null,
      points: doc.points || 0,
    }));

    const higherRankedCount = await BeauticianExpertise.countDocuments({
      points: { $gt: myExpertise.points || 0 },
    });

    const myRank = {
      rank: higherRankedCount + 1,
      userId: userId.toString(),
      name: user.name || 'You',
      avatarUrl: user.profileImage?.url || null,
      points: myExpertise.points || 0,
    };

    return {
      earningsBoost,
      careerJourney,
      topPerformers,
      myRank,
      profile: {
        currentLevel: myExpertise.currentLevel,
        currentTier: myExpertise.currentTier,
        points: myExpertise.points,
        monthlyEarnings: myExpertise.monthlyEarnings,
        fiveStarRatingsCount: myExpertise.fiveStarRatingsCount,
      },
    };
  }

  async updateConfig(payload) {
    const update = {};
    if (payload.earningsBoost) {
      update.earningsBoost = {
        enabled: payload.earningsBoost.enabled ?? true,
        title: payload.earningsBoost.title ?? 'Earnings Boost!',
        goalAmount: Number(payload.earningsBoost.goalAmount ?? 15000),
        bonusCommissionPercent: Number(payload.earningsBoost.bonusCommissionPercent ?? 5),
      };
    }
    if (Array.isArray(payload.levels)) {
      update.levels = payload.levels.map((lvl, idx) => ({
        levelNumber: Number(lvl.levelNumber),
        title: String(lvl.title || '').trim(),
        unlockLevel: Number(lvl.unlockLevel ?? 0),
        requiredFiveStarRatings: Number(lvl.requiredFiveStarRatings ?? 0),
        order: Number(lvl.order ?? idx + 1),
      }));
    }

    const config = await ExpertiseConfig.findOneAndUpdate(
      { key: 'default' },
      { $set: update },
      { new: true, upsert: true },
    ).lean();
    return config;
  }

  async listBeauticians({ page = 1, limit = 20, search = '' } = {}) {
    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.min(100, Math.max(1, Number(limit) || 20));
    const skip = (pageNum - 1) * limitNum;

    const userFilter = {
      role: { $in: ['beautician', 'partner'] },
      deletedAt: null,
    };
    if (search) {
      userFilter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { phone: { $regex: search, $options: 'i' } },
      ];
    }

    const [users, total] = await Promise.all([
      User.find(userFilter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .select('name phone email profileImage role')
        .lean(),
      User.countDocuments(userFilter),
    ]);

    const userIds = users.map((u) => u._id);
    const expertiseDocs = await BeauticianExpertise.find({ userId: { $in: userIds } }).lean();
    const expertiseMap = new Map(expertiseDocs.map((doc) => [doc.userId.toString(), doc]));

    const items = users.map((u) => {
      const exp = expertiseMap.get(u._id.toString());
      return {
        userId: u._id,
        name: u.name || 'Beautician',
        phone: u.phone || '',
        avatarUrl: u.profileImage?.url || null,
        currentLevel: exp?.currentLevel ?? 1,
        currentTier: exp?.currentTier ?? 'Beginner',
        points: exp?.points ?? 0,
        monthlyEarnings: exp?.monthlyEarnings ?? 0,
        fiveStarRatingsCount: exp?.fiveStarRatingsCount ?? 0,
        updatedAt: exp?.updatedAt || null,
      };
    });

    items.sort((a, b) => b.points - a.points);

    return {
      items,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
    };
  }

  async updateBeautician(userId, payload) {
    const user = await User.findById(userId).select('_id').lean();
    if (!user) {
      throw new AppError('User not found', HttpStatus.NOT_FOUND);
    }

    const update = {};
    if (payload.currentLevel !== undefined) update.currentLevel = Number(payload.currentLevel);
    if (payload.currentTier !== undefined) update.currentTier = String(payload.currentTier).trim();
    if (payload.points !== undefined) update.points = Number(payload.points);
    if (payload.monthlyEarnings !== undefined) update.monthlyEarnings = Number(payload.monthlyEarnings);
    if (payload.fiveStarRatingsCount !== undefined) {
      update.fiveStarRatingsCount = Number(payload.fiveStarRatingsCount);
    }

    const updated = await BeauticianExpertise.findOneAndUpdate(
      { userId },
      { $set: update },
      { new: true, upsert: true },
    ).lean();

    return updated;
  }
}
