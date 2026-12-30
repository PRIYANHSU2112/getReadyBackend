import Joi from 'joi';

const objectId = Joi.string().regex(/^[0-9a-fA-F]{24}$/).message('Invalid ObjectId');

export const paymentValidator = {
  createOrder: Joi.object({
    bookingId: objectId.allow(null, '').optional(),
    subscriptionId: Joi.string().trim().max(64).optional().allow(null, ''),
    // Ignored for booking and subscription payments: the server-side amount is charged instead.
    amount: Joi.number().positive().when('bookingId', {
      is: Joi.string().hex().length(24),
      then: Joi.optional(),
      otherwise: Joi.when('subscriptionId', { is: Joi.string().min(1), then: Joi.optional(), otherwise: Joi.required() }),
    }),
    currency: Joi.string().default('INR').optional(),
    idempotencyKey: Joi.string().allow('', null).optional(),
    metadata: Joi.object().optional(),
  }),

  verifyPayment: Joi.object({
    orderId: Joi.string().required(),
    paymentId: Joi.string().required(),
    signature: Joi.string().trim().required(),
  }),

  refundPayment: Joi.object({
    amount: Joi.number().positive().optional(),
    reason: Joi.string().max(255).allow('', null).optional(),
  }),

  // Service-to-service (booking cancellation); the gateway keeps /payments/internal/* admin-only.
  bookingRefund: Joi.object({
    bookingId: objectId.required(),
    amount: Joi.number().min(0).required(),
    reason: Joi.string().max(255).allow('', null).optional(),
  }),
};
