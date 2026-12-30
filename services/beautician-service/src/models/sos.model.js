import mongoose from 'mongoose';

export const SOS_STATUS = Object.freeze({
  ACTIVE: 'ACTIVE',
  ACKNOWLEDGED: 'ACKNOWLEDGED',
  RESOLVED: 'RESOLVED',
  CANCELLED: 'CANCELLED',
});

const pointSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: { type: [Number], default: undefined }, // [lng, lat]
    accuracy: { type: Number, default: null },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const sosAlertSchema = new mongoose.Schema(
  {
    beauticianUserId: { type: String, required: true, index: true },
    beautician: {
      profileId: { type: String, default: null },
      name: { type: String, default: null },
      phone: { type: String, default: null },
      photoUrl: { type: String, default: null },
      city: { type: String, default: null },
    },
    location: { type: pointSchema, default: null },
    // Last N positions while the alert is open (bounded server-side).
    locationTrail: { type: [pointSchema], default: [] },
    bookingId: { type: String, default: null, index: true },
    booking: {
      bookingNumber: { type: String, default: null },
      status: { type: String, default: null },
      scheduledDate: { type: String, default: null },
      scheduledStartTime: { type: Date, default: null },
      customerName: { type: String, default: null },
      customerPhone: { type: String, default: null },
      address: { type: String, default: null },
      services: { type: [String], default: [] },
    },
    message: { type: String, trim: true, maxlength: 500, default: null },
    status: { type: String, enum: Object.values(SOS_STATUS), default: SOS_STATUS.ACTIVE, index: true },
    acknowledgedBy: { type: String, default: null },
    acknowledgedAt: { type: Date, default: null },
    resolvedBy: { type: String, default: null },
    resolvedAt: { type: Date, default: null },
    resolutionNotes: { type: String, trim: true, maxlength: 2000, default: null },
  },
  { timestamps: true },
);

// Admin "open alerts" poll: status + newest first, kept small and indexed.
sosAlertSchema.index({ status: 1, createdAt: -1 });

sosAlertSchema.methods.toJSON = function toJSON() {
  const obj = this.toObject();
  obj.id = obj._id?.toString();
  return obj;
};

export const SosAlertModel = mongoose.models.SosAlert || mongoose.model('SosAlert', sosAlertSchema);
export default SosAlertModel;
