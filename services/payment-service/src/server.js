import http from 'http';
import { logger } from '@getready/logger';
import { RabbitMQConnection, EventPublisher, OutboxEventRecorder, OutboxPublisher } from '@getready/rabbitmq';
import { config } from './config/index.js';
import { connectDatabase } from './database/index.js';
import { PaymentOutboxModel } from './models/outbox.model.js';
import { createApp } from './app.js';

async function startServer() {
  try {
    await connectDatabase(config.database.uri);

    // The connection keeps retrying in the background when RabbitMQ is down at startup.
    const rmqConnection = new RabbitMQConnection(config.rabbitmq.url, 'payment-service');
    try {
      await rmqConnection.connect();
    } catch (err) {
      logger.warn({ err }, 'RabbitMQ unavailable at startup; payment events wait in the outbox');
    }

    // Payment events (PaymentSucceeded confirms the booking) go through the outbox so a
    // captured payment is never lost to a broker outage.
    const outboxRelay = new OutboxPublisher(PaymentOutboxModel, new EventPublisher(rmqConnection, 'payment-service'));
    outboxRelay.start();

    const { app } = createApp(new OutboxEventRecorder(PaymentOutboxModel, 'Payment'));
    app.locals.dbConnected = true;

    const server = http.createServer(app);

    server.listen(config.port, () => {
      logger.info({ port: config.port, service: 'payment-service' }, 'Payment Service listening on port ' + config.port);
    });

    const shutdown = async (signal) => {
      logger.info({ signal }, 'Shutting down Payment Service...');
      server.close(async () => {
        outboxRelay.stop();
        await rmqConnection.close();
        logger.info('HTTP server and RabbitMQ closed.');
        process.exit(0);
      });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (error) {
    logger.error({ error }, 'Failed to start Payment Service');
    process.exit(1);
  }
}

startServer();
