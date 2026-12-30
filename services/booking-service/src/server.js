import http from 'http';
import { logger } from '@getready/logger';
import { RabbitMQConnection, EventPublisher, EventConsumer } from '@getready/rabbitmq';
import { config } from './config/index.js';
import { mongooseConnection } from './database/index.js';
import { BookingConsumer } from './events/booking.consumer.js';
import { createApp } from './app.js';

let server;
let rabbitConnection;

async function bootstrap() {
  try {
    await mongooseConnection.connect(config.mongoUri);

    // The connection keeps retrying in the background when RabbitMQ is down at startup.
    // The payment consumer binds whenever it (re)connects, so paid bookings still get
    // confirmed once the broker is back. Direct publishes are best-effort (.catch).
    rabbitConnection = new RabbitMQConnection(config.rabbitmqUrl, 'booking-service');
    try {
      await rabbitConnection.connect();
    } catch (rabbitErr) {
      logger.warn({ err: rabbitErr }, 'RabbitMQ unavailable on booking-service startup; will consume once it connects');
    }

    const eventPublisher = new EventPublisher(rabbitConnection, 'booking-service');
    const { app, bookingService } = createApp({ eventPublisher });
    try {
      const bookingConsumer = new BookingConsumer(new EventConsumer(rabbitConnection, 'booking-service'), bookingService);
      await bookingConsumer.start();
    } catch (consumerErr) {
      logger.error({ err: consumerErr }, 'Booking payment consumer failed to start; continuing without it');
    }

    server = http.createServer(app);

    server.listen(config.port, () => {
      logger.info(
        { port: config.port, service: 'booking-service' },
        `Booking Service running on port ${config.port}`,
      );
    });
  } catch (err) {
    logger.error(err, 'Booking Service startup failed');
    process.exit(1);
  }
}

async function shutdown() {
  logger.info('Booking Service shutting down gracefully...');
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (rabbitConnection) {
    await rabbitConnection.close();
  }
  await mongooseConnection.disconnect();
  logger.info('Booking Service stopped');
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

bootstrap();
