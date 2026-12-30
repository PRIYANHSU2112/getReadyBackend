import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { logger } from '@getready/logger';
import { config } from '../config/index.js';

const STAFF_ROLES = new Set(['admin', 'super_admin', 'ops', 'support']);
let ioInstance = null;

export function getSocketIO() {
  return ioInstance;
}

export function emitToRooms(rooms, event, data) {
  if (!ioInstance) return;
  const list = Array.isArray(rooms) ? rooms : [rooms];
  const uniqueRooms = [...new Set(list.filter(Boolean))];
  if (!uniqueRooms.length) return;

  let broadcaster = ioInstance;
  for (const room of uniqueRooms) {
    broadcaster = broadcaster.to(room);
  }
  broadcaster.emit(event, data);
}

async function canAccessTicket(ticketId, user) {
  if (user.isStaff) return true;
  if (!ticketId || !config.services?.content) return false;
  try {
    const res = await fetch(`${config.services.content}/api/v1/support/${encodeURIComponent(ticketId)}`, {
      method: 'GET',
      headers: {
        'x-user-id': String(user.id),
        'x-user-role': String(user.role || ''),
      },
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function attachSocketServer(httpServer) {
  const io = new Server(httpServer, {
    path: '/socket.io',
    cors: {
      origin: true,
      credentials: true,
      methods: ['GET', 'POST'],
    },
    transports: ['websocket', 'polling'],
  });

  io.use((socket, next) => {
    try {
      const authToken = socket.handshake.auth?.token;
      const headerAuth = socket.handshake.headers?.authorization;
      const raw =
        authToken ||
        (typeof headerAuth === 'string' && headerAuth.startsWith('Bearer ')
          ? headerAuth.slice(7).trim()
          : '');

      if (!raw) {
        return next(new Error('Authentication token required'));
      }

      const token = raw.startsWith('Bearer ') ? raw.slice(7).trim() : raw;
      const decoded = jwt.verify(token, config.jwt.secret);
      const userId = decoded.sub || decoded.id;
      if (decoded.tokenType === 'refresh' || !userId) {
        return next(new Error('Invalid token'));
      }

      const role = String(decoded.role || '').toLowerCase();
      socket.user = {
        id: String(userId),
        role,
        email: decoded.email || '',
        phone: decoded.phone || '',
        isStaff: STAFF_ROLES.has(role),
      };
      return next();
    } catch (err) {
      return next(new Error(err?.name === 'TokenExpiredError' ? 'Token expired' : 'Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.user;
    socket.join(`user:${user.id}`);
    if (user.isStaff) {
      socket.join('support:staff');
    }

    logger.debug({ userId: user.id, role: user.role, socketId: socket.id }, 'Socket.IO client connected');

    socket.on('ticket:join', async ({ ticketId } = {}, ack) => {
      try {
        if (!ticketId) {
          if (typeof ack === 'function') ack({ ok: false, error: 'ticketId required' });
          return;
        }
        const allowed = await canAccessTicket(ticketId, user);
        if (!allowed) {
          if (typeof ack === 'function') ack({ ok: false, error: 'Forbidden' });
          return;
        }
        socket.join(`ticket:${ticketId}`);
        if (typeof ack === 'function') ack({ ok: true, room: `ticket:${ticketId}` });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('ticket:leave', ({ ticketId } = {}) => {
      if (ticketId) {
        socket.leave(`ticket:${ticketId}`);
      }
    });

    socket.on('ticket:typing', ({ ticketId, isTyping } = {}) => {
      if (!ticketId) return;
      socket.to(`ticket:${ticketId}`).emit('ticket:typing', {
        ticketId: String(ticketId),
        userId: user.id,
        isStaff: user.isStaff,
        isTyping: Boolean(isTyping),
      });
    });

    socket.on('disconnect', (reason) => {
      logger.debug({ userId: user.id, socketId: socket.id, reason }, 'Socket.IO client disconnected');
    });
  });

  ioInstance = io;
  logger.info('Socket.IO server attached to API Gateway');
  return io;
}
