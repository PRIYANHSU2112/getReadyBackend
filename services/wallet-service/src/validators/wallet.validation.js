import Joi from 'joi';

const objectId = Joi.string().regex(/^[0-9a-fA-F]{24}$/).message('Invalid ObjectId');

export const walletValidator = {
  createTopupOrder: Joi.object({
    amount: Joi.number().positive().min(1).max(50000).required(),
  }),

  verifyTopupPayment: Joi.object({
    orderId: Joi.string().required(),
    paymentId: Joi.string().required(),
    signature: Joi.string().trim().required(),
  }),

  creditDebitWallet: Joi.object({
    userId: objectId.required(),
    amount: Joi.number().positive().required(),
    category: Joi.string().optional(),
    referenceId: Joi.string().allow('', null).optional(),
    description: Joi.string().max(255).allow('', null).optional(),
  }),

  // Service-to-service (booking checkout); the gateway keeps /wallet/internal/* admin-only.
  bookingDebit: Joi.object({
    userId: Joi.string().trim().max(64).required(),
    bookingId: Joi.string().trim().max(64).required(),
    bookingNumber: Joi.string().trim().max(64).allow('', null).optional(),
    amount: Joi.number().positive().required(),
  }),

  bookingRefund: Joi.object({
    bookingId: Joi.string().trim().max(64).required(),
    amount: Joi.number().min(0).allow(null).optional(),
  }),

  // A cancelled booking's online part refunded into the wallet (customer chose "Glow Wallet").
  bookingCancelCredit: Joi.object({
    userId: Joi.string().trim().max(64).required(),
    bookingId: Joi.string().trim().max(64).required(),
    bookingNumber: Joi.string().trim().max(64).allow('', null).optional(),
    amount: Joi.number().positive().required(),
  }),

  addPoints: Joi.object({
    points: Joi.number().integer().positive().required(),
    reason: Joi.string().max(255).optional(),
    referenceId: Joi.string().optional(),
  }),

  deductPoints: Joi.object({
    points: Joi.number().integer().positive().required(),
    reason: Joi.string().max(255).optional(),
    referenceId: Joi.string().optional(),
  }),

  listTransactionsQuery: Joi.object({
    limit: Joi.number().integer().min(1).max(100).default(20),
    page: Joi.number().integer().min(1).default(1),
    type: Joi.string().valid('CREDIT', 'DEBIT').optional(),
    // M9: one or more WalletTransactionCategory values, comma-separated.
    category: Joi.string().pattern(/^[A-Z_]+(,[A-Z_]+)*$/).max(200).optional(),
  }),

  updateLoyaltyRules: Joi.object({
    earnRatio: Joi.number().min(0).max(1).optional(),
    redeemRatio: Joi.number().min(0).max(1).optional(),
    minPointsToRedeem: Joi.number().integer().min(0).optional(),
    maxRedeemPercentage: Joi.number().min(0).max(100).optional(),
    isActive: Joi.boolean().optional(),
  }),
};
