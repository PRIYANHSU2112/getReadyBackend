import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { BookingService } from '../../services/booking-service/src/services/booking.service.js';
import { BOOKING_STATUS, ITEM_STATUS, ASSIGNMENT_STATUS } from '../../services/booking-service/src/models/booking.models.js';

const BOOKING_ID = '65fc8e129182a1048b111500';
const CUSTOMER_ID = '65fc8e129182a1048b111001';
const BEAUTICIAN_A = '65fc8e129182a1048b111010';
const BEAUTICIAN_B = '65fc8e129182a1048b111011';

const beautician = (id) => ({ userId: id, role: 'beautician' });
const customer = { userId: CUSTOMER_ID, role: 'customer' };
const admin = { userId: '65fc8e129182a1048b111003', role: 'admin' };
const stranger = { userId: '65fc8e129182a1048b1119ff', role: 'beautician' };

/**
 * Builds a booking document stand-in: one or two assignments, each owning one item.
 */
function makeBooking({ status = BOOKING_STATUS.ASSIGNED, assignments = 1 } = {}) {
  const items = [
    { _id: 'item-a', assignedBeauticianId: BEAUTICIAN_A, assignedBeauticianName: 'A', status: ITEM_STATUS.ASSIGNED },
  ];
  const beauticianAssignments = [
    {
      beauticianId: BEAUTICIAN_A,
      beauticianName: 'A',
      assignedItemIds: ['item-a'],
      assignmentStatus: ASSIGNMENT_STATUS.ASSIGNED,
    },
  ];
  if (assignments === 2) {
    items.push({ _id: 'item-b', assignedBeauticianId: BEAUTICIAN_B, assignedBeauticianName: 'B', status: ITEM_STATUS.ASSIGNED });
    beauticianAssignments.push({
      beauticianId: BEAUTICIAN_B,
      beauticianName: 'B',
      assignedItemIds: ['item-b'],
      assignmentStatus: ASSIGNMENT_STATUS.ASSIGNED,
    });
  }

  return {
    _id: { toString: () => BOOKING_ID },
    bookingNumber: 'GRB-0001',
    accountOwnerId: CUSTOMER_ID,
    userId: CUSTOMER_ID,
    status,
    items,
    beauticianAssignments,
    statusHistory: [],
    startOtp: '1234',
    endOtp: '5678',
    save: jest.fn().mockResolvedValue(true),
    toObject() {
      return { ...this };
    },
  };
}

describe('Booking assignment lifecycle (accept/reject, en_route/reached)', () => {
  let bookingRepo;
  let publisher;
  let service;
  let booking;

  const build = (opts) => {
    booking = makeBooking(opts);
    bookingRepo.findById.mockResolvedValue(booking);
    return booking;
  };

  beforeEach(() => {
    bookingRepo = { findById: jest.fn() };
    publisher = { publish: jest.fn().mockResolvedValue(true) };
    service = new BookingService(bookingRepo, {}, {}, {}, publisher);
    build();
  });

  describe('ownership', () => {
    it('hides the booking from an unrelated beautician', async () => {
      await expect(service.respondToAssignment(BOOKING_ID, { action: 'ACCEPT' }, stranger)).rejects.toThrow(
        /not found/i,
      );
      expect(booking.save).not.toHaveBeenCalled();
    });

    it('refuses the customer: accepting is not theirs to do', async () => {
      await expect(service.respondToAssignment(BOOKING_ID, { action: 'ACCEPT' }, customer)).rejects.toThrow(
        /not allowed/i,
      );
    });

    it('lets an admin act when there is a single assignment', async () => {
      const result = await service.respondToAssignment(BOOKING_ID, { action: 'ACCEPT' }, admin);
      expect(result.beauticianAssignments[0].assignmentStatus).toBe(ASSIGNMENT_STATUS.ACCEPTED);
    });

    it('requires an admin to name the beautician on a multi-assignment booking', async () => {
      build({ assignments: 2 });
      await expect(service.respondToAssignment(BOOKING_ID, { action: 'ACCEPT' }, admin)).rejects.toThrow(
        /beauticianId is required/i,
      );
    });

    it('only ever touches the acting beautician\'s own assignment', async () => {
      build({ assignments: 2 });
      await service.respondToAssignment(BOOKING_ID, { action: 'ACCEPT' }, beautician(BEAUTICIAN_B));
      const [a, b] = booking.beauticianAssignments;
      expect(a.assignmentStatus).toBe(ASSIGNMENT_STATUS.ASSIGNED);
      expect(b.assignmentStatus).toBe(ASSIGNMENT_STATUS.ACCEPTED);
    });
  });

  describe('accept', () => {
    it('persists the acceptance and publishes an event', async () => {
      await service.respondToAssignment(BOOKING_ID, { action: 'accept' }, beautician(BEAUTICIAN_A));
      const assignment = booking.beauticianAssignments[0];
      expect(assignment.assignmentStatus).toBe(ASSIGNMENT_STATUS.ACCEPTED);
      expect(assignment.acceptedAt).toBeInstanceOf(Date);
      expect(booking.save).toHaveBeenCalled();
      expect(publisher.publish).toHaveBeenCalledWith(
        'booking.assignment_accepted',
        expect.anything(),
        expect.objectContaining({ bookingId: BOOKING_ID, beauticianId: BEAUTICIAN_A }),
      );
    });

    it('cannot be accepted twice', async () => {
      await service.respondToAssignment(BOOKING_ID, { action: 'ACCEPT' }, beautician(BEAUTICIAN_A));
      await expect(
        service.respondToAssignment(BOOKING_ID, { action: 'ACCEPT' }, beautician(BEAUTICIAN_A)),
      ).rejects.toThrow(/already ACCEPTED/i);
    });

    it.each([BOOKING_STATUS.COMPLETED, BOOKING_STATUS.CANCELLED, BOOKING_STATUS.STARTED])(
      'is refused on a booking in status %s',
      async (status) => {
        build({ status });
        await expect(
          service.respondToAssignment(BOOKING_ID, { action: 'ACCEPT' }, beautician(BEAUTICIAN_A)),
        ).rejects.toThrow(/Cannot respond/i);
      },
    );
  });

  describe('reject', () => {
    it('requires a reason', async () => {
      await expect(
        service.respondToAssignment(BOOKING_ID, { action: 'REJECT' }, beautician(BEAUTICIAN_A)),
      ).rejects.toThrow(/reason is required/i);
      expect(booking.save).not.toHaveBeenCalled();
    });

    it('releases the items and sends the booking back for assignment', async () => {
      await service.respondToAssignment(
        BOOKING_ID,
        { action: 'REJECT', reason: 'Double booked' },
        beautician(BEAUTICIAN_A),
      );

      const assignment = booking.beauticianAssignments[0];
      expect(assignment.assignmentStatus).toBe(ASSIGNMENT_STATUS.REJECTED);
      expect(assignment.rejectionReason).toBe('Double booked');
      expect(booking.items[0].assignedBeauticianId).toBeNull();
      expect(booking.items[0].status).toBe(ITEM_STATUS.PENDING);
      expect(booking.status).toBe(BOOKING_STATUS.ASSIGNMENT_PENDING);
    });

    it('leaves the booking partially assigned when another beautician remains', async () => {
      build({ assignments: 2 });
      await service.respondToAssignment(
        BOOKING_ID,
        { action: 'REJECT', reason: 'Unwell' },
        beautician(BEAUTICIAN_A),
      );
      expect(booking.status).toBe(BOOKING_STATUS.PARTIALLY_ASSIGNED);
      expect(booking.items[1].assignedBeauticianId).toBe(BEAUTICIAN_B);
    });

    it('publishes a rejection event carrying the reason', async () => {
      await service.respondToAssignment(
        BOOKING_ID,
        { action: 'REJECT', reason: 'Too far' },
        beautician(BEAUTICIAN_A),
      );
      expect(publisher.publish).toHaveBeenCalledWith(
        'booking.assignment_rejected',
        expect.anything(),
        expect.objectContaining({ beauticianId: BEAUTICIAN_A, reason: 'Too far' }),
      );
    });
  });

  describe('progress: en_route → reached', () => {
    it('rejects an unknown status', async () => {
      await expect(
        service.updateAssignmentProgress(BOOKING_ID, { status: 'TELEPORTED' }, beautician(BEAUTICIAN_A)),
      ).rejects.toThrow(/status must be one of/i);
    });

    it('moves ASSIGNED → EN_ROUTE and sets the booking to ARRIVING', async () => {
      const result = await service.updateAssignmentProgress(
        BOOKING_ID,
        { status: 'en_route' },
        beautician(BEAUTICIAN_A),
      );
      expect(booking.beauticianAssignments[0].assignmentStatus).toBe(ASSIGNMENT_STATUS.EN_ROUTE);
      expect(booking.beauticianAssignments[0].enRouteAt).toBeInstanceOf(Date);
      expect(result.status).toBe(BOOKING_STATUS.ARRIVING);
    });

    it('will not skip straight to REACHED', async () => {
      await expect(
        service.updateAssignmentProgress(BOOKING_ID, { status: 'REACHED' }, beautician(BEAUTICIAN_A)),
      ).rejects.toThrow(/Cannot move from ASSIGNED to REACHED/i);
    });

    it('accepts REACHED once EN_ROUTE', async () => {
      await service.updateAssignmentProgress(BOOKING_ID, { status: 'EN_ROUTE' }, beautician(BEAUTICIAN_A));
      await service.updateAssignmentProgress(BOOKING_ID, { status: 'REACHED' }, beautician(BEAUTICIAN_A));
      expect(booking.beauticianAssignments[0].assignmentStatus).toBe(ASSIGNMENT_STATUS.REACHED);
      expect(booking.beauticianAssignments[0].reachedAt).toBeInstanceOf(Date);
    });

    it('does not replay EN_ROUTE', async () => {
      await service.updateAssignmentProgress(BOOKING_ID, { status: 'EN_ROUTE' }, beautician(BEAUTICIAN_A));
      await expect(
        service.updateAssignmentProgress(BOOKING_ID, { status: 'EN_ROUTE' }, beautician(BEAUTICIAN_A)),
      ).rejects.toThrow(/Cannot move from EN_ROUTE to EN_ROUTE/i);
    });

    it('refuses progress after the visit has started', async () => {
      build({ status: BOOKING_STATUS.STARTED });
      await expect(
        service.updateAssignmentProgress(BOOKING_ID, { status: 'EN_ROUTE' }, beautician(BEAUTICIAN_A)),
      ).rejects.toThrow(/Cannot report progress/i);
    });

    it('never exposes the OTPs to the beautician', async () => {
      const result = await service.updateAssignmentProgress(
        BOOKING_ID,
        { status: 'EN_ROUTE' },
        beautician(BEAUTICIAN_A),
      );
      expect(result.startOtp).toBeUndefined();
      expect(result.endOtp).toBeUndefined();
    });
  });
});
