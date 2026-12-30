import { describe, it, expect, jest } from '@jest/globals';
import {
  EventPublisher,
  EventConsumer,
  OutboxEventRecorder,
  OutboxPublisher,
  routingKeyFor,
} from '../../packages/rabbitmq/index.js';

function fakeChannel() {
  return {
    publish: jest.fn().mockReturnValue(true),
    prefetch: jest.fn().mockResolvedValue(undefined),
    assertQueue: jest.fn().mockResolvedValue({}),
    bindQueue: jest.fn().mockResolvedValue(undefined),
    consume: jest.fn().mockResolvedValue({ consumerTag: 'tag-1' }),
  };
}

/** Stands in for RabbitMQConnection: starts disconnected; `connectNow` mimics a (re)connect. */
function fakeConnection() {
  const listeners = new Set();
  const connection = {
    channel: null,
    onReady: (listener) => listeners.add(listener),
    isReady: () => Boolean(connection.channel),
    getChannel: () => {
      if (!connection.channel) throw new Error('RabbitMQ channel not initialized. Call connect() first.');
      return connection.channel;
    },
    async connectNow() {
      connection.channel = fakeChannel();
      for (const listener of listeners) await listener(connection.channel);
      return connection.channel;
    },
  };
  return connection;
}

describe('RabbitMQ messaging resilience', () => {
  it('derives the routing keys consumers bind to', () => {
    expect(routingKeyFor('PaymentSucceeded')).toBe('payment.succeeded');
    expect(routingKeyFor('PaymentFailed')).toBe('payment.failed');
    expect(routingKeyFor('WalletCredited')).toBe('wallet.credited');
  });

  it('EventPublisher exposes publishDomainEvent, which payment and wallet services call', async () => {
    const connection = fakeConnection();
    const channel = await connection.connectNow();
    const publisher = new EventPublisher(connection, 'payment-service');

    await publisher.publishDomainEvent('PaymentSucceeded', { bookingId: 'b1' }, { aggregateId: 'p1' });

    expect(channel.publish).toHaveBeenCalledWith(
      'getready.domain.events',
      'payment.succeeded',
      expect.any(Buffer),
      expect.objectContaining({ type: 'PaymentSucceeded' }),
    );
  });

  it('starts a consumer subscribed while RabbitMQ was down once it connects, and rebinds after a reconnect', async () => {
    const connection = fakeConnection();
    const consumer = new EventConsumer(connection, 'booking-service');

    await consumer.subscribe('booking-service.payment-events', ['payment.succeeded'], async () => {});

    const first = await connection.connectNow();
    expect(first.consume).toHaveBeenCalledWith('booking-service.payment-events', expect.any(Function), { noAck: false });

    const second = await connection.connectNow();
    expect(second.bindQueue).toHaveBeenCalledWith('booking-service.payment-events', 'getready.domain.events', 'payment.succeeded');
    expect(second.consume).toHaveBeenCalledTimes(1);
  });

  it('records events in the outbox instead of sending them directly', async () => {
    const outboxModel = { create: jest.fn().mockResolvedValue({}) };
    const recorder = new OutboxEventRecorder(outboxModel, 'Payment');

    await recorder.publishDomainEvent('PaymentSucceeded', { bookingId: 'b1' }, { aggregateId: 'p1' });

    expect(outboxModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        aggregateType: 'Payment',
        aggregateId: 'p1',
        eventType: 'PaymentSucceeded',
        routingKey: 'payment.succeeded',
        payload: { bookingId: 'b1' },
        status: 'PENDING',
      }),
    );
  });

  it('leaves outbox rows pending while RabbitMQ is down, then relays them', async () => {
    const record = {
      eventType: 'PaymentSucceeded',
      routingKey: 'payment.succeeded',
      aggregateType: 'Payment',
      aggregateId: 'p1',
      payload: { bookingId: 'b1' },
      attempts: 0,
      status: 'PENDING',
      save: jest.fn().mockResolvedValue(undefined),
    };
    const outboxModel = {
      find: jest.fn(() => ({ sort: () => ({ limit: () => ({ exec: async () => [record] }) }) })),
    };
    const connection = fakeConnection();
    const relay = new OutboxPublisher(outboxModel, new EventPublisher(connection, 'payment-service'));

    expect(await relay.publishPending()).toBe(0);
    expect(record.attempts).toBe(0);

    const channel = await connection.connectNow();
    expect(await relay.publishPending()).toBe(1);
    expect(record.status).toBe('PUBLISHED');
    expect(channel.publish).toHaveBeenCalledWith('getready.domain.events', 'payment.succeeded', expect.any(Buffer), expect.any(Object));
  });
});
