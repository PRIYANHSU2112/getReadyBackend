import mongoose from 'mongoose';

// One row per physical install. A token moving to another account is re-pointed, never duplicated.
const deviceTokenSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, index: true },
    token: { type: String, required: true, unique: true },
    platform: { type: String, enum: ['android', 'ios', 'web'], default: 'android' },
    app: { type: String, enum: ['customer', 'beautician', 'admin'], default: 'customer', index: true },
    lastSeenAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

export const DeviceTokenModel = mongoose.models.DeviceToken || mongoose.model('DeviceToken', deviceTokenSchema);
export default DeviceTokenModel;
