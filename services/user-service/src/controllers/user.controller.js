import { ApiResponse, HttpStatus } from '@getready/errors';

export const SELF_EDITABLE_FIELDS = Object.freeze(['name', 'email', 'gender', 'dob', 'languages']);

export class UserController {
  constructor(userService) {
    this.userService = userService;
  }

  create = async (req, res) => {
    const user = await this.userService.createUser(req.body);
    return ApiResponse.created(res, user, 'User created successfully');
  };

  list = async (req, res) => {
    const result = await this.userService.listUsers(req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Users fetched successfully');
  };

  getAdminStats = async (req, res) => {
    const stats = await this.userService.getAdminStats(req.query);
    return ApiResponse.success(res, stats, 'User stats retrieved successfully');
  };

  getById = async (req, res) => {
    const user = await this.userService.getUserById(req.params.id);
    return ApiResponse.success(res, user, 'User fetched successfully');
  };

  getMe = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const user = await this.userService.getUserById(userId);
    return ApiResponse.success(res, user, 'Profile fetched successfully');
  };

  update = async (req, res) => {
    const user = await this.userService.updateUser(req.params.id, req.body, req.file);
    return ApiResponse.success(res, user, 'User updated successfully');
  };

  updateMe = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    // Self-service may only touch profile fields; role, status, phone and password stay admin/OTP-only (S3).
    const body = {};
    for (const field of SELF_EDITABLE_FIELDS) {
      if (req.body?.[field] !== undefined) body[field] = req.body[field];
    }
    const user = await this.userService.updateUser(userId, body, req.file);
    return ApiResponse.success(res, user, 'Profile updated successfully');
  };

  remove = async (req, res) => {
    await this.userService.deleteUser(req.params.id);
    return ApiResponse.success(res, { id: req.params.id }, 'User deleted successfully');
  };

  // Internal APIs for Auth Service & Inter-service calls
  internalAuthLookupEmail = async (req, res) => {
    const email = req.body?.email;
    if (!email) {
      return ApiResponse.success(res, null, 'Email lookup processed');
    }
    const user = await this.userService.findByEmailForAuth(email);
    return ApiResponse.success(res, user);
  };

  internalAuthLookupPhone = async (req, res) => {
    const phone = req.body?.phone;
    if (!phone) {
      return ApiResponse.success(res, null, 'Phone lookup processed');
    }
    const user = await this.userService.findByPhoneForAdminAuth(phone);
    return ApiResponse.success(res, user);
  };

  internalFindOrCreateMobile = async (req, res) => {
    const data = req.body || { phone: '9876543210' };
    const user = await this.userService.findOrCreateMobileUser(data);
    return ApiResponse.success(res, user);
  };

  internalUpdateLastLogin = async (req, res) => {
    const user = await this.userService.updateLastLogin(req.params.id, req.body || {});
    return ApiResponse.success(res, user);
  };

  internalSetPasswordByEmail = async (req, res) => {
    const email = req.body?.email;
    const newPassword = req.body?.newPassword;
    // Never fall back to a default password.
    if (!email || typeof newPassword !== 'string' || newPassword.length < 8) {
      return res.status(HttpStatus.BAD_REQUEST).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'email and a newPassword of at least 8 characters are required' },
      });
    }
    const user = await this.userService.setPasswordByEmail(email, newPassword);
    return ApiResponse.success(res, user);
  };

  internalBanAccount = async (req, res) => {
    const { phone, email, role, reason } = req.body || {};
    const result = await this.userService.banAccount({ phone, email, role, reason });
    return ApiResponse.success(res, result, 'Account deactivated and sign-in blocked');
  };

  /** M5: the caller's own referrals (first names only; no contact details of other users). */
  myReferrals = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    const result = await this.userService.listMyReferrals(userId, req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Referrals fetched successfully');
  };

  listReferrals = async (req, res) => {
    const result = await this.userService.listReferrals(req.query);
    return ApiResponse.paginated(res, result.items, result.meta, 'Referrals fetched successfully');
  };

  /** The caller's invited / successful / earned totals and the programme's reward amounts. */
  myReferralStats = async (req, res) => {
    const userId = req.headers['x-user-id'] || req.user?.id;
    return ApiResponse.success(res, await this.userService.myReferralStats(userId), 'Referral stats fetched successfully');
  };

  referralStats = async (_req, res) => {
    return ApiResponse.success(res, await this.userService.referralProgramStats(), 'Referral stats fetched successfully');
  };

  // Internal (wallet-service): reward claim after a booking completes, then confirmation once credited.
  internalClaimReferralReward = async (req, res) => {
    const { refereeId, bookingId, bookingValue } = req.body || {};
    if (!refereeId || !bookingId) {
      return ApiResponse.success(res, { eligible: false, reason: 'MISSING_INPUT' });
    }
    return ApiResponse.success(res, await this.userService.claimReferralReward({ refereeId, bookingId, bookingValue }));
  };

  internalReferralRewardCredited = async (req, res) => {
    return ApiResponse.success(res, await this.userService.markReferralRewardCredited(req.body?.refereeId));
  };
}
