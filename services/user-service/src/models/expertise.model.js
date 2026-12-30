import mongoose from 'mongoose';

const careerLevelSchema = new mongoose.Schema(
  {
    levelNumber: { type: Number, required: true },
    title: { type: String, required: true, trim: true },
    unlockLevel: { type: Number, required: true, default: 0 },
    requiredFiveStarRatings: { type: Number, default: 0, min: 0 },
    order: { type: Number, default: 0 },
  },
  { _id: false },
);

const expertiseConfigSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    earningsBoost: {
      enabled: { type: Boolean, default: true },
      title: { type: String, default: 'Earnings Boost!' },
      goalAmount: { type: Number, default: 15000, min: 0 },
      bonusCommissionPercent: { type: Number, default: 5, min: 0, max: 100 },
    },
    levels: {
      type: [careerLevelSchema],
      default: [
        { levelNumber: 4, title: 'Elite Beautician', unlockLevel: 30, requiredFiveStarRatings: 20, order: 1 },
        { levelNumber: 3, title: 'Specialist', unlockLevel: 20, requiredFiveStarRatings: 10, order: 2 },
        { levelNumber: 5, title: 'Gold Expert', unlockLevel: 15, requiredFiveStarRatings: 5, order: 3 },
        { levelNumber: 2, title: 'Senior Pro', unlockLevel: 10, requiredFiveStarRatings: 3, order: 4 },
        { levelNumber: 1, title: 'Beginner', unlockLevel: 0, requiredFiveStarRatings: 0, order: 5 },
      ],
    },
  },
  { timestamps: true },
);

const beauticianExpertiseSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true,
    },
    currentLevel: { type: Number, default: 1, min: 0 },
    currentTier: { type: String, default: 'Beginner', trim: true },
    points: { type: Number, default: 0, min: 0, index: true },
    monthlyEarnings: { type: Number, default: 0, min: 0 },
    fiveStarRatingsCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);

export const ExpertiseConfig = mongoose.model('ExpertiseConfig', expertiseConfigSchema);
export const BeauticianExpertise = mongoose.model('BeauticianExpertise', beauticianExpertiseSchema);
