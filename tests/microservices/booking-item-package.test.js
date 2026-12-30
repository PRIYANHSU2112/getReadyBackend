import { describe, it, expect } from '@jest/globals';
import { BookingModel as Booking } from '../../services/booking-service/src/models/booking.models.js';

describe('booking item schema keeps custom package selections', () => {
  it('persists packageType and selectedServices on an item', () => {
    const doc = new Booking({ items: [{
      participantId: '65fc8e129182a1048b111001', customerProfileId: 'u', participantName: 'A',
      itemType: 'PACKAGE', packageType: 'CUSTOM', serviceId: 'pkg', serviceName: 'Bliss',
      basePrice: 999, unitPrice: 999, totalPrice: 999,
      selectedServices: [{ serviceId: 'sA', name: 'Eyebrow shaping', durationMin: 20 }],
    }] });
    const item = doc.toObject().items[0];
    expect(item.packageType).toBe('CUSTOM');
    expect(item.selectedServices).toEqual([{ serviceId: 'sA', name: 'Eyebrow shaping', durationMin: 20 }]);
  });
});
