import Joi from 'joi';

const objectId = Joi.string().regex(/^[0-9a-fA-F]{24}$/).message('Invalid ObjectId');

export const notificationValidator = {
  listQuery: Joi.object({
    limit: Joi.number().integer().min(1).max(100).default(20),
    page: Joi.number().integer().min(1).default(1),
  }),

  sendNotification: Joi.object({
    userId: objectId.required(),
    title: Joi.string().max(255).required(),
    body: Joi.string().max(1000).allow('').optional(),
    channel: Joi.string().valid('IN_APP', 'PUSH', 'SMS', 'EMAIL').default('IN_APP'),
    data: Joi.object().optional(),
    push: Joi.object().optional(),
  }),

  broadcast: Joi.object({
    title: Joi.string().trim().min(1).max(255).required(),
    body: Joi.string().max(2000).allow('').default(''),
    channel: Joi.string().uppercase().valid('IN_APP', 'PUSH', 'SMS', 'EMAIL').default('PUSH'),
    audience: Joi.string()
      .uppercase()
      .valid('ALL_USERS', 'ALL_CUSTOMERS', 'BEAUTICIANS', 'VIP_MEMBERS')
      .default('ALL_CUSTOMERS'),
    data: Joi.object().optional().default({}),
  }),

  updateAdmin: Joi.object({
    title: Joi.string().trim().min(1).max(255).optional(),
    body: Joi.string().max(2000).allow('').optional(),
    channel: Joi.string().uppercase().valid('IN_APP', 'PUSH', 'SMS', 'EMAIL').optional(),
    audience: Joi.string()
      .uppercase()
      .valid('ALL_USERS', 'ALL_CUSTOMERS', 'BEAUTICIANS', 'VIP_MEMBERS', 'SINGLE_USER')
      .optional(),
    data: Joi.object().optional(),
  }).min(1),

  deviceToken: Joi.object({
    token: Joi.string().trim().min(20).max(4096).required(),
    platform: Joi.string().valid('android', 'ios', 'web').default('android'),
    app: Joi.string().valid('customer', 'beautician', 'admin').default('customer'),
  }),
};
