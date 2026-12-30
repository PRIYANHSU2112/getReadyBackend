import mongoose from 'mongoose';
import { ForbiddenError, NotFoundError, ValidationError } from '@getready/errors';
import { emitSocketEvent, dispatchSupportNotification } from './realtime-notifier.js';

// Support staff see every ticket; everyone else is scoped to their own (S12).
export const SUPPORT_STAFF_ROLES = ['admin', 'super_admin', 'ops', 'support'];

export function isSupportStaff(role) {
  return SUPPORT_STAFF_ROLES.includes(String(role || '').toLowerCase());
}

function asObjectId(value) {
  return value && mongoose.Types.ObjectId.isValid(value) ? new mongoose.Types.ObjectId(value) : null;
}

export class SupportService {
  constructor(ticketRepo, eventPublisher = null) {
    this.ticketRepo = ticketRepo;
    this.eventPublisher = eventPublisher;
  }

  /**
   * Resolves the owner filter for a caller. Staff get an unscoped view; a
   * non-staff caller without a verified identity gets nothing at all.
   */
  static ownerScope(actor = {}) {
    if (actor.isStaff) return null;
    const userId = asObjectId(actor.userId);
    if (!userId) throw new ForbiddenError('Authentication required to access support tickets');
    return userId;
  }

  async list(query = {}, actor = {}) {
    const page = parseInt(query.page || '1', 10);
    const limit = Math.min(parseInt(query.limit || '25', 10), 100);
    const filter = {};

    const ownerId = SupportService.ownerScope(actor);
    if (ownerId) {
      filter.userId = ownerId;
    }

    if (query.status && query.status !== 'all' && query.status !== 'ALL') {
      filter.status = query.status.toUpperCase();
    }
    if (query.priority && query.priority !== 'all') {
      filter.priority = query.priority.toUpperCase();
    }
    if (query.search && query.search.trim()) {
      const regex = new RegExp(query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ subject: regex }, { ticketNumber: regex }, { userName: regex }];
    }
    if (query.source && query.source !== 'all' && query.source !== 'ALL') {
      const src = String(query.source).toLowerCase();
      const sourceCond =
        src === 'beautician'
          ? { $or: [{ userRole: /^beautician$/i }, { category: { $in: ['Partner', 'Payout'] } }] }
          : { userRole: { $not: /^beautician$/i }, category: { $nin: ['Partner', 'Payout'] } };
      if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, sourceCond];
        delete filter.$or;
      } else {
        Object.assign(filter, sourceCond);
      }
    }

    return this.ticketRepo.findWithPagination({
      filter,
      page,
      limit,
      sortBy: query.sortBy || 'createdAt',
      sortOrder: query.sortOrder || 'desc',
    });
  }

  async getById(id, actor = {}) {
    const ownerId = SupportService.ownerScope(actor);
    const ticket = await this.ticketRepo.findById(id);
    if (!ticket) throw new NotFoundError('Ticket not found');
    // Not-found rather than forbidden: a foreign ticket must not be distinguishable.
    if (ownerId && String(ticket.userId || '') !== String(ownerId)) {
      throw new NotFoundError('Ticket not found');
    }
    return ticket;
  }

  /**
   * `userId` always comes from the verified request identity (never the body);
   * triage fields are accepted only from support staff.
   */
  async create(data = {}, actor = {}) {
    const subject = (data.subject || data.name || '').trim();
    if (!subject) throw new ValidationError('Subject is required');

    const description = data.description ? String(data.description).trim() : null;
    const ownerId = actor.isStaff
      ? asObjectId(data.userId) || asObjectId(actor.userId)
      : asObjectId(actor.userId);

    const initialMessages = description
      ? [{ sender: actor.isStaff ? 'AGENT' : 'USER', message: description, createdAt: new Date() }]
      : [];

    const ticket = await this.ticketRepo.create({
      subject,
      description,
      category: data.category || 'General',
      priority: (data.priority || 'MEDIUM').toUpperCase(),
      status: (actor.isStaff && data.status ? data.status : 'OPEN').toUpperCase(),
      ...(actor.isStaff && data.assignedTo ? { assignedTo: data.assignedTo } : {}),
      userId: ownerId,
      userName: data.userName || (['Partner', 'Payout'].includes(data.category) ? 'Beautician' : 'Customer'),
      userPhone: data.userPhone || null,
      userRole:
        actor.role ||
        data.userRole ||
        (['Partner', 'Payout'].includes(data.category) ? 'beautician' : 'customer'),
      messages: initialMessages,
    });

    const ticketJson = typeof ticket.toJSON === 'function' ? ticket.toJSON() : ticket;
    const rooms = ['support:staff', ...(ownerId ? [`user:${ownerId}`] : [])];
    emitSocketEvent(rooms, 'ticket:created', { ticket: ticketJson });

    if (!actor.isStaff) {
      emitSocketEvent('support:staff', 'admin:notification', {
        type: 'support_ticket',
        ticketId: String(ticket._id),
        ticketNumber: ticketJson.ticketNumber || ticketJson.id,
        title: `New Ticket #${ticketJson.ticketNumber || ticketJson.id}`,
        body: `${ticketJson.userName || 'User'}: ${subject}`,
        createdAt: new Date().toISOString(),
      });
    }

    if (ownerId && !actor.isStaff) {
      const app =
        String(ticketJson.category || '').toLowerCase() === 'partner' ||
        String(actor.role || '').toLowerCase() === 'beautician'
          ? 'beautician'
          : 'customer';
      dispatchSupportNotification({
        userId: ownerId,
        title: `Support Ticket #${ticketJson.ticketNumber || ticketJson.id} Raised`,
        body: `We received your request: "${subject}". Our support team will reply shortly.`,
        data: {
          type: 'support_ticket',
          ticketId: String(ticket._id),
          ticketNumber: ticketJson.ticketNumber || ticketJson.id,
        },
        push: { channelId: 'default', app },
      });
    }

    return ticket;
  }

  async addMessage(id, data = {}, actor = {}) {
    const text = String(data.message || '').trim();
    const imageUrl = data.imageUrl ? String(data.imageUrl).trim() : null;
    if (!text && !imageUrl) throw new ValidationError('Message or image is required');

    const existing = await this.getById(id, actor);
    const sender = actor.isStaff ? 'AGENT' : 'USER';
    const messageEntry = {
      sender,
      message: text,
      ...(imageUrl ? { imageUrl } : {}),
      createdAt: new Date(),
    };

    const extraFields = {};
    if (sender === 'AGENT' && existing.status === 'OPEN') {
      extraFields.status = 'IN_PROGRESS';
    } else if (sender === 'USER' && (existing.status === 'RESOLVED' || existing.status === 'CLOSED')) {
      extraFields.status = 'OPEN';
    }

    const updated = await this.ticketRepo.appendMessage(id, messageEntry, extraFields);
    if (!updated) throw new NotFoundError('Ticket not found');

    // When an agent replies, all prior user messages have been seen; and vice versa.
    const counterpartSender = sender === 'AGENT' ? 'USER' : 'AGENT';
    const synced = (await this.ticketRepo.markMessagesRead(id, counterpartSender)) || updated;

    const ticketJson = typeof synced.toJSON === 'function' ? synced.toJSON() : synced;
    const savedMsg = synced.messages?.[synced.messages.length - 1] || messageEntry;
    const rooms = [
      `ticket:${synced._id}`,
      'support:staff',
      ...(synced.userId ? [`user:${synced.userId}`] : []),
    ];

    emitSocketEvent(rooms, 'ticket:message', {
      ticketId: String(synced._id),
      ticketNumber: ticketJson.ticketNumber || ticketJson.id,
      message: savedMsg,
      status: synced.status,
      ticket: ticketJson,
    });

    if (sender === 'USER') {
      emitSocketEvent('support:staff', 'admin:notification', {
        type: 'support_ticket',
        ticketId: String(synced._id),
        ticketNumber: ticketJson.ticketNumber || ticketJson.id,
        title: `New Reply • #${ticketJson.ticketNumber || ticketJson.id}`,
        body: text
          ? `${synced.userName || 'User'}: ${text.length > 90 ? `${text.slice(0, 87)}...` : text}`
          : `${synced.userName || 'User'} sent an image`,
        createdAt: new Date().toISOString(),
      });
    } else if (sender === 'AGENT' && synced.userId) {
      const app =
        String(synced.category || '').toLowerCase() === 'partner' ||
        String(synced.userRole || '').toLowerCase() === 'beautician'
          ? 'beautician'
          : 'customer';
      const bodyPreview = text
        ? text.length > 120
          ? `${text.slice(0, 117)}...`
          : text
        : 'Sent an image attachment';
      dispatchSupportNotification({
        userId: synced.userId,
        title: `Support Reply • #${ticketJson.ticketNumber || ticketJson.id}`,
        body: bodyPreview,
        data: {
          type: 'support_ticket',
          ticketId: String(synced._id),
          ticketNumber: ticketJson.ticketNumber || ticketJson.id,
        },
        push: { channelId: 'default', app },
      });
    }

    return {
      ticket: ticketJson,
      message: savedMsg,
    };
  }

  async markAsRead(id, actor = {}) {
    await this.getById(id, actor);
    const senderToMark = actor.isStaff ? 'USER' : 'AGENT';
    const updated = await this.ticketRepo.markMessagesRead(id, senderToMark);
    if (!updated) throw new NotFoundError('Ticket not found');

    const ticketJson = typeof updated.toJSON === 'function' ? updated.toJSON() : updated;
    const rooms = [
      `ticket:${updated._id}`,
      'support:staff',
      ...(updated.userId ? [`user:${updated.userId}`] : []),
    ];
    emitSocketEvent(rooms, 'ticket:read', {
      ticketId: String(updated._id),
      reader: actor.isStaff ? 'AGENT' : 'USER',
      ticket: ticketJson,
    });

    return ticketJson;
  }

  async update(id, data = {}, actor = {}) {
    const ownerId = SupportService.ownerScope(actor);
    const existing = await this.getById(id, actor);
    if (ownerId) {
      // Confirm ownership before any write, and keep triage fields staff-only.
      delete data.status;
      delete data.assignedTo;
      delete data.resolutionNotes;
      delete data.resolution;
    }
    const payload = { ...data };
    delete payload.userId;
    if (data.name && !data.subject) payload.subject = data.name;
    if (payload.status) payload.status = payload.status.toUpperCase();
    if (payload.priority) payload.priority = payload.priority.toUpperCase();

    const ticket = await this.ticketRepo.update(id, payload);
    if (!ticket) throw new NotFoundError('Ticket not found');

    const ticketJson = typeof ticket.toJSON === 'function' ? ticket.toJSON() : ticket;
    const rooms = [
      `ticket:${ticket._id}`,
      'support:staff',
      ...(ticket.userId ? [`user:${ticket.userId}`] : []),
    ];
    emitSocketEvent(rooms, 'ticket:updated', { ticket: ticketJson });

    if (
      actor.isStaff &&
      payload.status &&
      payload.status !== existing.status &&
      ticket.userId
    ) {
      const app =
        String(ticket.category || '').toLowerCase() === 'partner' ||
        String(ticket.userRole || '').toLowerCase() === 'beautician'
          ? 'beautician'
          : 'customer';
      dispatchSupportNotification({
        userId: ticket.userId,
        title: `Ticket #${ticketJson.ticketNumber || ticketJson.id} Updated`,
        body: `Your support ticket status is now ${ticket.status.replace('_', ' ')}.`,
        data: {
          type: 'support_ticket',
          ticketId: String(ticket._id),
          ticketNumber: ticketJson.ticketNumber || ticketJson.id,
          status: ticket.status,
        },
        push: { channelId: 'default', app },
      });
    }

    return ticket;
  }

  async delete(id, actor = {}) {
    if (!actor.isStaff) throw new ForbiddenError('Only support staff can delete tickets');
    const ticket = await this.ticketRepo.delete(id);
    if (!ticket) throw new NotFoundError('Ticket not found');
    return { id, deleted: true };
  }

  async getAdminStats(query = {}) {
    let startDate = query.startDate;
    let endDate = query.endDate;

    if (query.period && !startDate) {
      const now = new Date();
      if (query.period === 'today') {
        startDate = new Date(now.setHours(0, 0, 0, 0)).toISOString();
      } else if (query.period === 'week') {
        const d = new Date();
        d.setDate(d.getDate() - 7);
        startDate = d.toISOString();
      } else if (query.period === 'month') {
        const d = new Date();
        d.setDate(d.getDate() - 30);
        startDate = d.toISOString();
      }
    }

    return this.ticketRepo.getAdminStats({
      startDate,
      endDate,
      priority: query.priority,
      category: query.category,
    });
  }
}
