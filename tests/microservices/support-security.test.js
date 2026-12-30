import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import mongoose from 'mongoose';
import { SupportService } from '../../services/content-service/src/services/support.service.js';

const OWNER_ID = '65fc8e129182a1048b111001';
const OTHER_ID = '65fc8e129182a1048b111002';

const customer = { userId: OWNER_ID, role: 'customer', isStaff: false };
const otherCustomer = { userId: OTHER_ID, role: 'customer', isStaff: false };
const anonymous = { userId: null, role: '', isStaff: false };
const admin = { userId: '65fc8e129182a1048b111003', role: 'admin', isStaff: true };

describe('Support ticket access control (S12)', () => {
  let ticketRepo;
  let supportService;

  beforeEach(() => {
    ticketRepo = {
      findWithPagination: jest.fn().mockResolvedValue({ items: [], total: 0, page: 1, limit: 25, totalPages: 0 }),
      findById: jest.fn().mockResolvedValue({
        _id: '65fc8e129182a1048b111500',
        subject: 'Refund not received',
        userId: new mongoose.Types.ObjectId(OWNER_ID),
      }),
      create: jest.fn().mockImplementation((data) => ({ _id: '65fc8e129182a1048b111501', ...data })),
      update: jest.fn().mockImplementation((id, data) => ({ _id: id, ...data })),
      delete: jest.fn().mockResolvedValue({ _id: '65fc8e129182a1048b111500' }),
      getAdminStats: jest.fn().mockResolvedValue({ total: 0 }),
    };
    supportService = new SupportService(ticketRepo);
  });

  describe('list', () => {
    it('scopes a customer to their own tickets', async () => {
      await supportService.list({}, customer);
      const { filter } = ticketRepo.findWithPagination.mock.calls[0][0];
      expect(String(filter.userId)).toBe(OWNER_ID);
    });

    it('keeps the owner scope alongside a search filter', async () => {
      await supportService.list({ search: 'refund' }, customer);
      const { filter } = ticketRepo.findWithPagination.mock.calls[0][0];
      expect(String(filter.userId)).toBe(OWNER_ID);
      expect(filter.$or).toBeDefined();
    });

    it('does not scope support staff', async () => {
      await supportService.list({}, admin);
      const { filter } = ticketRepo.findWithPagination.mock.calls[0][0];
      expect(filter.userId).toBeUndefined();
    });

    it('refuses an unauthenticated listing instead of returning every ticket', async () => {
      await expect(supportService.list({}, anonymous)).rejects.toThrow(/Authentication required/i);
      expect(ticketRepo.findWithPagination).not.toHaveBeenCalled();
    });
  });

  describe('getById', () => {
    it('lets the owner read their ticket', async () => {
      await expect(supportService.getById('65fc8e129182a1048b111500', customer)).resolves.toBeTruthy();
    });

    it('hides another customer ticket as not-found', async () => {
      await expect(supportService.getById('65fc8e129182a1048b111500', otherCustomer)).rejects.toThrow(/not found/i);
    });

    it('lets support staff read any ticket', async () => {
      await expect(supportService.getById('65fc8e129182a1048b111500', admin)).resolves.toBeTruthy();
    });
  });

  describe('create', () => {
    it('takes userId from the request identity, never the body', async () => {
      const created = await supportService.create({ subject: 'Help', userId: OTHER_ID }, customer);
      expect(String(created.userId)).toBe(OWNER_ID);
    });

    it('ignores client-supplied triage fields', async () => {
      const created = await supportService.create(
        { subject: 'Help', status: 'RESOLVED', assignedTo: 'agent-1' },
        customer,
      );
      expect(created.status).toBe('OPEN');
      expect(created.assignedTo).toBeUndefined();
    });

    it('does not let an unauthenticated caller claim a userId', async () => {
      const created = await supportService.create({ subject: 'Help', userId: OTHER_ID, status: 'CLOSED' }, anonymous);
      expect(created.userId).toBeNull();
      expect(created.status).toBe('OPEN');
    });

    it('allows staff to open a ticket on behalf of a user and set triage fields', async () => {
      const created = await supportService.create(
        { subject: 'Help', userId: OWNER_ID, status: 'IN_PROGRESS', assignedTo: 'agent-1' },
        admin,
      );
      expect(String(created.userId)).toBe(OWNER_ID);
      expect(created.status).toBe('IN_PROGRESS');
      expect(created.assignedTo).toBe('agent-1');
    });
  });

  describe('update / delete', () => {
    it('blocks a customer from editing another customer ticket', async () => {
      await expect(
        supportService.update('65fc8e129182a1048b111500', { subject: 'hijacked' }, otherCustomer),
      ).rejects.toThrow(/not found/i);
      expect(ticketRepo.update).not.toHaveBeenCalled();
    });

    it('strips triage fields and userId from a customer edit', async () => {
      await supportService.update(
        '65fc8e129182a1048b111500',
        { description: 'more detail', status: 'RESOLVED', assignedTo: 'agent-1', userId: OTHER_ID },
        customer,
      );
      const payload = ticketRepo.update.mock.calls[0][1];
      expect(payload.description).toBe('more detail');
      expect(payload.status).toBeUndefined();
      expect(payload.assignedTo).toBeUndefined();
      expect(payload.userId).toBeUndefined();
    });

    it('lets staff set status', async () => {
      await supportService.update('65fc8e129182a1048b111500', { status: 'resolved' }, admin);
      expect(ticketRepo.update.mock.calls[0][1].status).toBe('RESOLVED');
    });

    it('allows deletion only for staff', async () => {
      await expect(supportService.delete('65fc8e129182a1048b111500', customer)).rejects.toThrow(/support staff/i);
      expect(ticketRepo.delete).not.toHaveBeenCalled();
      await expect(supportService.delete('65fc8e129182a1048b111500', admin)).resolves.toEqual({
        id: '65fc8e129182a1048b111500',
        deleted: true,
      });
    });
  });
});
