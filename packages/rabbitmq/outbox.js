import { randomUUID } from 'node:crypto';
import { logger } from '@getready/logger';
import { routingKeyFor } from './publisher.js';

/**
 * Publisher stand-in whose `publishDomainEvent` stores the event in an outbox collection
 * instead of sending it. An OutboxPublisher relays the rows once RabbitMQ is reachable,
 * so an event (e.g. PaymentSucceeded) survives a broker outage or a restart.
 */
export class OutboxEventRecorder {
  /**
   * @param {import('mongoose').Model} outboxModel - schema compatible with BookingOutbox
   * @param {string} aggregateType - e.g. "Payment"
   */
  constructor(outboxModel, aggregateType) {
    this.outboxModel = outboxModel;
    this.aggregateType = aggregateType;
  }

  async publishDomainEvent(eventType, data, options = {}) {
    const eventId = randomUUID();
    await this.outboxModel.create({
      eventId,
      aggregateType: this.aggregateType,
      aggregateId: String(options.aggregateId || eventId),
      eventType,
      eventVersion: options.eventVersion || 1,
      routingKey: routingKeyFor(eventType),
      payload: data,
      correlationId: options.correlationId || eventId,
      causationId: options.causationId || eventId,
      status: 'PENDING',
    });
    return { eventId, eventType };
  }
}

export class OutboxPublisher {
  /**
   * @param {import('mongoose').Model} outboxModel
   * @param {import('./publisher.js').EventPublisher} eventPublisher
   * @param {object} [options]
   */
  constructor(outboxModel, eventPublisher, options = {}) {
    this.outboxModel = outboxModel;
    this.eventPublisher = eventPublisher;
    this.batchSize = options.batchSize || 50;
    this.pollIntervalMs = options.pollIntervalMs || 2000;
    this.timer = null;
    this.isRunning = false;
    this.isPolling = false;
  }

  start() {
    if (this.timer) return;
    this.isRunning = true;
    this.timer = setInterval(() => {
      // A slow database round-trip must not let two polls publish the same rows.
      if (this.isPolling) return;
      this.isPolling = true;
      this.publishPending()
        .catch((err) => {
          logger.error({ err }, 'Error during outbox polling');
        })
        .finally(() => {
          this.isPolling = false;
        });
    }, this.pollIntervalMs);
    logger.info('OutboxPublisher background polling started');
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.isRunning = false;
    logger.info('OutboxPublisher stopped');
  }

  async publishPending() {
    if (!this.outboxModel || !this.eventPublisher) return 0;
    // While the broker is down, leave rows PENDING instead of spending their retry attempts.
    if (this.eventPublisher.rabbitConnection?.isReady?.() === false) return 0;

    const pending = await this.outboxModel
      .find({ status: 'PENDING', attempts: { $lt: 5 } })
      .sort({ createdAt: 1 })
      .limit(this.batchSize)
      .exec();

    if (!pending.length) return 0;

    let successCount = 0;
    for (const record of pending) {
      try {
        const routingKey = record.routingKey || `${record.aggregateType.toLowerCase()}.${record.eventType.toLowerCase()}`;
        await this.eventPublisher.publish(
          routingKey,
          record.eventType,
          record.payload,
          {
            aggregateId: record.aggregateId,
            correlationId: record.correlationId,
            causationId: record.causationId,
            eventVersion: record.eventVersion || 1,
          },
        );

        record.status = 'PUBLISHED';
        record.publishedAt = new Date();
        await record.save();
        successCount += 1;
      } catch (err) {
        record.attempts = (record.attempts || 0) + 1;
        record.lastError = err.message;
        if (record.attempts >= 5) {
          record.status = 'FAILED';
        }
        await record.save();
        logger.error({ err, outboxId: record._id, eventType: record.eventType }, 'Failed to publish outbox record');
      }
    }

    return successCount;
  }
}
