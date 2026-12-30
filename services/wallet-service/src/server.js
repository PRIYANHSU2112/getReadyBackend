import http from 'http';
import { logger } from '@getready/logger';
import { RabbitMQConnection, EventPublisher, EventConsumer, OutboxEventRecorder, OutboxPublisher } from '@getready/rabbitmq';
import { config } from './config/index.js';
import { connectDatabase } from './database/index.js';
import { WalletOutboxModel } from './models/outbox.model.js';
import { createApp } from './app.js';
import { WalletConsumer } from './events/wallet.consumer.js';

async function startServer() {
  try {
    await connectDatabase(config.database.uri);

    // The connection keeps retrying in the background when RabbitMQ is down at startup;
    // the consumer binds its queues whenever it (re)connects.
    const rmqConnection = new RabbitMQConnection(config.rabbitmq.url, 'wallet-service');
    try {
      await rmqConnection.connect();
    } catch (err) {
      logger.warn({ err }, 'RabbitMQ unavailable at startup; wallet events wait in the outbox');
    }

    const outboxRelay = new OutboxPublisher(WalletOutboxModel, new EventPublisher(rmqConnection, 'wallet-service'));
    outboxRelay.start();

    const { app, walletService, beauticianWalletService } = createApp(new OutboxEventRecorder(WalletOutboxModel, 'Wallet'));
    app.locals.dbConnected = true;

    try {
      const eventConsumer = new EventConsumer(rmqConnection, 'wallet-service');
      const walletConsumer = new WalletConsumer(eventConsumer, walletService, beauticianWalletService);
      await walletConsumer.start();
    } catch (err) {
      // Event consumption is degraded, but the HTTP API must stay available.
      logger.error({ err }, 'Wallet event consumer failed to start; continuing without it');
    }

    const server = http.createServer(app);

    server.listen(config.port, () => {
      logger.info({ port: config.port, service: 'wallet-service' }, 'Wallet Service listening on port ' + config.port);
    });

    const shutdown = async (signal) => {
      logger.info({ signal }, 'Shutting down Wallet Service...');
      server.close(async () => {
        outboxRelay.stop();
        await rmqConnection.close();
        logger.info('HTTP server and RabbitMQ closed.');
        process.exit(0);
      });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (err) {
    // Log under `err` so the serializer emits the message and stack.
    logger.error({ err }, 'Failed to start Wallet Service');
    process.exit(1);
  }
}

startServer();
