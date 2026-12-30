import mongoose from 'mongoose';

// Domain events waiting to be relayed to RabbitMQ (see OutboxEventRecorder / OutboxPublisher).
const paymentOutboxSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true, unique: true, index: true },
    aggregateType: { type: String, default: 'Payment', index: true },
    aggregateId: { type: String, required: true, index: true },
    eventType: { type: String, required: true, index: true },
    eventVersion: { type: Number, default: 1 },
    routingKey: { type: String, required: true },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    correlationId: { type: String, required: true },
    causationId: { type: String, required: true },
    status: {
      type: String,
      enum: ['PENDING', 'PUBLISHED', 'FAILED'],
      default: 'PENDING',
      index: true,
    },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: null },
    publishedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const PaymentOutboxModel = mongoose.models.PaymentOutbox || mongoose.model('PaymentOutbox', paymentOutboxSchema);
