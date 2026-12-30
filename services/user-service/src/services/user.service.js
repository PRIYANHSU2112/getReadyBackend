import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { AppError, HttpStatus, ErrorCodes } from '@getready/errors';
import { EVENT_TYPES } from '@getready/rabbitmq';

/**
 * Referral & Earn: when a referred customer's first completed booking is worth at least
 * `minBookingValue`, the referrer gets `referrerReward` and the new customer `refereeReward`
 * (Glow Wallet credits, paid once by wallet-service).
 */
export const REFERRAL_PROGRAM = Object.freeze({
  referrerReward: Number(process.env.REFERRAL_REFERRER_REWARD || 200),
  refereeReward: Number(process.env.REFERRAL_REFEREE_REWARD || 100),
  minBookingValue: Number(process.env.REFERRAL_MIN_BOOKING_VALUE || 499),
});

export class UserService {
  /**
   * @param {import('../repositories/user.repository.js').UserRepository} userRepository
   * @param {import('./storage.service.js').StorageService} storageService
   * @param {import('./rbac.service.js').RbacService} rbacService
   * @param {import('@getready/rabbitmq').EventPublisher|null} eventPublisher
   */
  constructor(userRepository, storageService, rbacService, eventPublisher = null) {
    this.userRepository = userRepository;
    this.storageService = storageService;
    this.rbacService = rbacService;
    this.eventPublisher = eventPublisher;
  }

  #sanitize(user) {
    if (!user) return user;
    const obj = typeof user.toJSON === 'function' ? user.toJSON() : { ...user };
    delete obj.password;
    if (obj._id) obj.id = obj._id.toString();
    return obj;
  }

  async generateUniqueReferralCode() {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const code = crypto.randomBytes(4).toString('hex').toUpperCase();
      const existing = await this.userRepository.findByReferralCode(code);
      if (!existing) return code;
    }
    throw new AppError('Could not generate referral code', HttpStatus.INTERNAL_ERROR, ErrorCodes.INTERNAL_ERROR);
  }

  async #resolveReferrer(referrerCode) {
    if (!referrerCode) return null;
    const referrer = await this.userRepository.findByReferralCode(referrerCode);
    if (!referrer) {
      throw new AppError('Invalid referral code', HttpStatus.BAD_REQUEST, ErrorCodes.VALIDATION_ERROR);
    }
    return referrer._id;
  }

  async countByRole(roleSlug) {
    return this.userRepository.countActive({ role: roleSlug });
  }

  async createUser(data) {
    const { referralCode: referrerCode, ...rest } = data;

    if (!rest.email) delete rest.email;
    if (!rest.phone) delete rest.phone;

    const [existingEmail, existingPhone] = await Promise.all([
      rest.email ? this.userRepository.findByEmail(rest.email, { includeDeleted: true, lean: true }) : null,
      rest.phone ? this.userRepository.findByPhone(rest.phone, { includeDeleted: true, lean: true }) : null,
    ]);

    if (existingEmail) throw new AppError('Email already registered', HttpStatus.CONFLICT, ErrorCodes.CONFLICT);
    if (existingPhone) throw new AppError('Phone already registered', HttpStatus.CONFLICT, ErrorCodes.CONFLICT);

    const referredBy = await this.#resolveReferrer(referrerCode);
    const ownReferralCode = await this.generateUniqueReferralCode();

    const user = await this.userRepository.create({
      ...rest,
      referredBy,
      referralCode: ownReferralCode,
    });

    const sanitized = this.#sanitize(user);

    if (this.eventPublisher) {
      this.eventPublisher.publish('user.created', EVENT_TYPES.USER_CREATED, {
        userId: sanitized.id,
        name: sanitized.name,
        email: sanitized.email,
        phone: sanitized.phone,
        role: sanitized.role,
        referralCode: sanitized.referralCode,
      }).catch(() => {});
    }

    return sanitized;
  }

  async banAccount({ phone, email, role, reason } = {}) {
    if (!phone && !email) {
      throw new AppError(
        'Registered mobile number or email address is required.',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.VALIDATION_ERROR,
      );
    }

    const user = await this.userRepository.findForBan({ phone, email, role });
    if (!user) {
      throw new AppError(
        'No account found with the provided mobile number or email address.',
        HttpStatus.NOT_FOUND,
        ErrorCodes.NOT_FOUND,
      );
    }

    const alreadyBanned =
      user.isActive === false || Boolean(user.deletedAt) || user.status === 'DEACTIVATED';
    if (!alreadyBanned) {
      user.isActive = false;
      user.status = 'DEACTIVATED';
      user.deletedAt = new Date();
      user.fcmToken = null;
      if (reason) {
        user.notes = `[Play Store Ban/Deletion] ${String(reason).trim().slice(0, 300)}`;
      }
      await user.save();
    }

    return {
      userId: user._id.toString(),
      role: user.role,
      alreadyBanned,
      deactivatedAt: user.deletedAt,
    };
  }

  async findOrCreateMobileUser({ phone, role = 'customer', name, referralCode, fcmToken }) {
    let user = await this.userRepository.findByPhone(phone, { role, includeDeleted: true, lean: false });
    if (user) {
      if (user.isActive === false || user.deletedAt || user.status === 'SUSPENDED' || user.status === 'DEACTIVATED') {
        throw new AppError(
          'This account has been deactivated or banned. Please contact support.',
          HttpStatus.FORBIDDEN,
          ErrorCodes.FORBIDDEN,
        );
      }
      if (fcmToken) user.fcmToken = fcmToken;
      user.phoneVerifiedAt = new Date();
      user.lastLoginAt = new Date();
      await user.save();
      return this.#sanitize(user);
    }

    const referredBy = await this.#resolveReferrer(referralCode);
    const ownReferralCode = await this.generateUniqueReferralCode();

    user = await this.userRepository.create({
      name: name || 'User',
      phone,
      role,
      referredBy,
      referralCode: ownReferralCode,
      fcmToken: fcmToken || null,
      phoneVerifiedAt: new Date(),
      lastLoginAt: new Date(),
    });

    const sanitized = this.#sanitize(user);

    if (this.eventPublisher) {
      this.eventPublisher.publish('user.created', EVENT_TYPES.USER_CREATED, {
        userId: sanitized.id,
        name: sanitized.name,
        phone: sanitized.phone,
        role: sanitized.role,
      }).catch(() => {});
    }

    return sanitized;
  }

  async banAccount({ phone, email, role, reason } = {}) {
    if (!phone && !email) {
      throw new AppError(
        'Registered mobile number or email address is required.',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.VALIDATION_ERROR,
      );
    }

    const user = await this.userRepository.findForBan({ phone, email, role });
    if (!user) {
      throw new AppError(
        'No account found with the provided mobile number or email address.',
        HttpStatus.NOT_FOUND,
        ErrorCodes.NOT_FOUND,
      );
    }

    const alreadyBanned =
      user.isActive === false || Boolean(user.deletedAt) || user.status === 'DEACTIVATED';
    if (!alreadyBanned) {
      user.isActive = false;
      user.status = 'DEACTIVATED';
      user.deletedAt = new Date();
      user.fcmToken = null;
      if (reason) {
        user.notes = `[Play Store Ban/Deletion] ${String(reason).trim().slice(0, 300)}`;
      }
      await user.save();
    }

    return {
      userId: user._id.toString(),
      role: user.role,
      alreadyBanned,
      deactivatedAt: user.deletedAt,
    };
  }

  async findByEmailForAuth(email) {
    const user = await this.userRepository.findByEmail(email, { includePassword: true, lean: true });
    if (!user) return null;
    return {
      ...user,
      id: user._id.toString(),
      passwordHash: user.password,
    };
  }

  async findByPhoneForAdminAuth(phone) {
    const raw = String(phone || '').trim();
    if (!raw) return null;
    const digits = raw.replace(/\D/g, '');
    const local10 = digits.length >= 10 ? digits.slice(-10) : digits;
    const candidates = Array.from(
      new Set(
        [raw, digits, local10, `0${local10}`, `+91${local10}`, `91${local10}`, `+91 ${local10}`, `91 ${local10}`].filter(
          Boolean,
        ),
      ),
    );
    const allowedRoles = new Set(['admin', 'super_admin']);
    for (const candidate of candidates) {
      for (const role of allowedRoles) {
        const user = await this.userRepository.findByPhone(candidate, { role, lean: true });
        if (user && user.isActive !== false && !user.deletedAt) {
          return this.#sanitize(user);
        }
      }
    }
    return null;
  }

  async getUserById(id) {
    const user = await this.userRepository.findActiveById(id);
    if (!user) throw new AppError('User not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    return this.#sanitize(user);
  }

  async listUsers(query = {}) {
    const page = parseInt(query.page || '1', 10);
    const limit = Math.min(parseInt(query.limit || '10', 10), 100);
    const skip = (page - 1) * limit;

    const filter = { deletedAt: null };
    if (query.role) filter.role = query.role.toLowerCase();
    if (query.status) filter.status = query.status.toUpperCase();
    if (query.isActive !== undefined) filter.isActive = query.isActive === 'true' || query.isActive === true;
    if (query.search) {
      const regex = new RegExp(String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: regex }, { email: regex }, { phone: regex }];
    }

    const { items, total } = await this.userRepository.searchAndCount(filter, { skip, limit, sort: '-createdAt' });

    return {
      items: items.map((u) => this.#sanitize(u)),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async updateUser(id, data = {}, file = null) {
    const payload = { ...data };

    if (file && this.storageService) {
      const existingUser = await this.userRepository.findById(id).catch(() => null);
      const oldKey = existingUser?.profileImage?.publicId || existingUser?.profileImage?.key;
      const uploaded = await this.storageService.replace(file, oldKey, 'users/profile', true);
      payload.profileImage = {
        url: uploaded.url,
        publicId: uploaded.key,
        key: uploaded.key,
      };
      payload.profileImageUrl = uploaded.url;
    }

    if (payload.email === '') {
      delete payload.email;
    } else if (payload.email) {
      const existingEmail = await this.userRepository.findByEmail(payload.email, { includeDeleted: true, lean: true });
      if (existingEmail && String(existingEmail._id) !== String(id)) {
        throw new AppError('Email address is already registered to another account', HttpStatus.CONFLICT, ErrorCodes.CONFLICT);
      }
    }

    if (payload.password) {
      payload.password = await bcrypt.hash(payload.password, 12);
    }

    let updated;
    try {
      updated = await this.userRepository.updateById(id, payload);
    } catch (err) {
      if (err?.code === 11000) {
        const field = err?.keyPattern?.phone ? 'Phone number' : 'Email address';
        throw new AppError(`${field} is already registered to another account`, HttpStatus.CONFLICT, ErrorCodes.CONFLICT);
      }
      throw err;
    }
    if (!updated) throw new AppError('User not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);

    const sanitized = this.#sanitize(updated);

    if (this.eventPublisher) {
      this.eventPublisher.publish('user.updated', EVENT_TYPES.USER_UPDATED, {
        userId: id,
        name: sanitized.name,
        email: sanitized.email,
        phone: sanitized.phone,
      }).catch(() => {});
    }

    return sanitized;
  }

  async banAccount({ phone, email, role, reason } = {}) {
    if (!phone && !email) {
      throw new AppError(
        'Registered mobile number or email address is required.',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.VALIDATION_ERROR,
      );
    }

    const user = await this.userRepository.findForBan({ phone, email, role });
    if (!user) {
      throw new AppError(
        'No account found with the provided mobile number or email address.',
        HttpStatus.NOT_FOUND,
        ErrorCodes.NOT_FOUND,
      );
    }

    const alreadyBanned =
      user.isActive === false || Boolean(user.deletedAt) || user.status === 'DEACTIVATED';
    if (!alreadyBanned) {
      user.isActive = false;
      user.status = 'DEACTIVATED';
      user.deletedAt = new Date();
      user.fcmToken = null;
      if (reason) {
        user.notes = `[Play Store Ban/Deletion] ${String(reason).trim().slice(0, 300)}`;
      }
      await user.save();
    }

    return {
      userId: user._id.toString(),
      role: user.role,
      alreadyBanned,
      deactivatedAt: user.deletedAt,
    };
  }

  async updateLastLogin(id, extra = {}) {
    const updated = await this.userRepository.updateById(id, {
      lastLoginAt: new Date(),
      ...extra,
    });
    return this.#sanitize(updated);
  }

  async setPasswordByEmail(email, newPassword) {
    const user = await this.userRepository.findByEmail(email, { includePassword: true, lean: false });
    if (!user) throw new AppError('User not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);
    user.password = newPassword;
    await user.save();
    return this.#sanitize(user);
  }

  async deleteUser(id) {
    const deleted = await this.userRepository.softDelete(id);
    if (!deleted) throw new AppError('User not found', HttpStatus.NOT_FOUND, ErrorCodes.NOT_FOUND);

    if (this.eventPublisher) {
      this.eventPublisher.publish('user.deleted', EVENT_TYPES.USER_DELETED, {
        userId: id,
      }).catch(() => {});
    }

    return true;
  }

  parseDateRange(query = {}) {
    const period = query.period || query.dateFilter || '30d';
    const now = new Date();
    let startDate;
    let endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    if (query.startDate) {
      startDate = new Date(query.startDate);
      if (query.endDate) {
        endDate = new Date(query.endDate);
        endDate.setHours(23, 59, 59, 999);
      }
      return { startDate, endDate };
    }

    if (period === 'today') {
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    } else if (period === '7d' || period === 'this_week') {
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      startDate.setHours(0, 0, 0, 0);
    } else if (period === 'this_month' || period === 'month') {
      startDate = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    } else {
      startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      startDate.setHours(0, 0, 0, 0);
    }

    return { startDate, endDate };
  }

  async getAdminStats(query = {}) {
    const { startDate, endDate } = this.parseDateRange(query);
    return this.userRepository.getAdminStats({ startDate, endDate });
  }

  async listMyReferrals(userId, query = {}) {
    return this.userRepository.findReferralsBy(userId, query);
  }

  async listReferrals(query = {}) {
    return this.userRepository.findReferrals(query);
  }

  async myReferralStats(userId) {
    const stats = await this.userRepository.referralStats(userId);
    return {
      invited: stats.invited,
      successful: stats.successful,
      pending: stats.pending,
      totalEarned: stats.referrerEarnings,
      program: REFERRAL_PROGRAM,
    };
  }

  async referralProgramStats() {
    return { ...(await this.userRepository.referralStats()), program: REFERRAL_PROGRAM };
  }

  /**
   * wallet-service asks after a booking completes. Eligible only for a referred customer's booking
   * worth at least the minimum, once per customer; a replay for the same booking returns the same claim.
   */
  async claimReferralReward({ refereeId, bookingId, bookingValue }) {
    if (!(Number(bookingValue) >= REFERRAL_PROGRAM.minBookingValue)) {
      return { eligible: false, reason: 'BELOW_MINIMUM' };
    }
    let claim;
    try {
      claim = await this.userRepository.claimReferralReward(refereeId, bookingId, {
        referrerAmount: REFERRAL_PROGRAM.referrerReward,
        refereeAmount: REFERRAL_PROGRAM.refereeReward,
      });
    } catch (err) {
      if (err?.name === 'CastError') return { eligible: false, reason: 'NOT_REFERRED' };
      throw err;
    }
    if (!claim?.referralReward || !claim.referredBy) return { eligible: false, reason: 'NOT_ELIGIBLE' };
    return {
      eligible: true,
      status: claim.referralReward.status,
      refereeId: String(refereeId),
      referrerId: String(claim.referredBy),
      referrerAmount: claim.referralReward.referrerAmount,
      refereeAmount: claim.referralReward.refereeAmount,
    };
  }

  async markReferralRewardCredited(refereeId) {
    await this.userRepository.markReferralRewardCredited(refereeId);
    return { credited: true };
  }
}
