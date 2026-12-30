import mongoose from 'mongoose';

const notificationSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: false, default: null, index: true },
    audience: {
      type: String,
      enum: ['ALL_USERS', 'ALL_CUSTOMERS', 'BEAUTICIANS', 'VIP_MEMBERS', 'SINGLE_USER'],
      default: 'SINGLE_USER',
      index: true,
    },
    title: { type: String, required: true },
    body: { type: String, default: '' },
    channel: { type: String, enum: ['IN_APP', 'PUSH', 'SMS', 'EMAIL'], default: 'IN_APP' },
    read: { type: Boolean, default: false },
    readBy: [{ type: mongoose.Schema.Types.ObjectId }],
    deletedBy: [{ type: mongoose.Schema.Types.ObjectId }],
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    recipientCount: { type: Number, default: 1 },
    deliveredCount: { type: Number, default: 1 },
    deliveryStatus: {
      type: String,
      enum: ['PENDING', 'SENT', 'FAILED', 'RETRYING'],
      default: 'PENDING',
      index: true,
    },
    deliveryError: { type: String, default: null },
    retryCount: { type: Number, default: 0 },
    lastAttemptAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

notificationSchema.index({ userId: 1, deletedAt: 1, createdAt: -1 });
notificationSchema.index({ audience: 1, deletedAt: 1, createdAt: -1 });

notificationSchema.methods.toJSON = function toJSON() {
  const obj = this.toObject();
  obj.id = obj._id?.toString();
  return obj;
};

export const NotificationModel = mongoose.models.Notification || mongoose.model('Notification', notificationSchema);
export default NotificationModel;
