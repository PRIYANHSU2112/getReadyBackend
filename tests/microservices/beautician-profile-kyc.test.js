import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { beauticianValidator } from '../../services/beautician-service/src/validators/beautician.validation.js';
import { BeauticianProfileService } from '../../services/beautician-service/src/services/beautician.services.js';

const USER_ID = '65fc8e129182a1048b111001';

const validateUpdate = (payload) =>
  beauticianValidator.updateProfile.validate(payload, { abortEarly: false, stripUnknown: true });

describe('Beautician self-service profile validation', () => {
  it('accepts the full profile edit payload the app sends', () => {
    const payload = {
      bio: 'Senior stylist',
      gender: 'FEMALE',
      dateOfBirth: '1995-04-12',
      languages: ['Hindi', 'English', 'Marathi'],
      alternatePhone: '+919876543210',
      emergencyContact: { name: 'Asha', phone: '9876543211', relation: 'Sister' },
      address: {
        line1: '12 MG Road',
        city: 'Bhopal',
        state: 'Madhya Pradesh',
        pincode: '462003',
        country: 'India',
        location: { type: 'Point', coordinates: [77.4126, 23.2599] },
      },
      serviceRadiusKm: 15,
      workingHours: { start: '09:30', end: '18:30' },
      workingDays: ['Monday', 'Tuesday', 'Wednesday'],
    };
    const { error, value } = validateUpdate(payload);
    expect(error).toBeUndefined();
    expect(value.address.pincode).toBe('462003');
    expect(value.workingHours.end).toBe('18:30');
    expect(value.serviceRadiusKm).toBe(15);
  });

  it('still strips unknown and privileged fields', () => {
    const { value } = validateUpdate({
      bio: 'ok',
      kycStatus: 'VERIFIED',
      status: 'APPROVED',
      rating: 5,
      userId: 'someone-else',
    });
    expect(value).toEqual({ bio: 'ok' });
  });

  it.each([
    ['pincode', { address: { pincode: '0123' } }],
    ['workingHours', { workingHours: { start: '25:00', end: '18:00' } }],
    ['workingDays', { workingDays: ['Funday'] }],
    ['serviceRadiusKm', { serviceRadiusKm: 500 }],
    ['alternatePhone', { alternatePhone: 'not-a-phone' }],
    ['gender', { gender: 'UNKNOWN' }],
    ['future dateOfBirth', { dateOfBirth: '2999-01-01' }],
  ])('rejects an invalid %s', (_label, payload) => {
    expect(validateUpdate(payload).error).toBeDefined();
  });

  it('rejects an empty update', () => {
    expect(validateUpdate({}).error).toBeDefined();
  });

  it('validates PAN numbers', () => {
    expect(beauticianValidator.uploadPanCard.validate({ docNumber: 'ABCDE1234F' }).error).toBeUndefined();
    expect(beauticianValidator.uploadPanCard.validate({ docNumber: 'ABC1234' }).error).toBeDefined();
    expect(beauticianValidator.uploadPanCard.validate({}).error).toBeDefined();
  });
});

describe('BeauticianProfileService: profile update & PAN upload', () => {
  let profileRepo;
  let storageService;
  let userClient;
  let service;
  let profile;

  beforeEach(() => {
    profile = {
      _id: '65fc8e129182a1048b111500',
      userId: USER_ID,
      documents: [],
      kycStatus: 'PENDING',
      save: jest.fn().mockImplementation(async function save() {
        return this;
      }),
    };
    profileRepo = {
      findByUserId: jest.fn().mockResolvedValue(profile),
      create: jest.fn().mockResolvedValue(profile),
      updateByUserId: jest.fn().mockImplementation(async (userId, data) => ({ userId, ...data })),
    };
    storageService = {
      upload: jest.fn().mockResolvedValue({ url: 'https://cdn.test/kyc/pan.jpg', key: 'kyc/pan.jpg' }),
    };
    userClient = { updateUser: jest.fn().mockResolvedValue({ id: USER_ID }) };
    service = new BeauticianProfileService(profileRepo, null, null, null, storageService, userClient, null);
  });

  it('persists profile fields and forwards identity fields to user-service', async () => {
    await service.updateProfile(USER_ID, {
      gender: 'FEMALE',
      dateOfBirth: '1995-04-12',
      serviceRadiusKm: 12,
    });

    expect(userClient.updateUser).toHaveBeenCalledWith(USER_ID, { gender: 'FEMALE', dob: '1995-04-12' });
    const [, profilePayload] = profileRepo.updateByUserId.mock.calls[0];
    expect(profilePayload).toEqual({ serviceRadiusKm: 12 });
  });

  it('fails loudly when the identity sync is rejected', async () => {
    userClient.updateUser.mockResolvedValue(null);
    await expect(service.updateProfile(USER_ID, { gender: 'FEMALE' })).rejects.toThrow(/identity details/i);
    expect(profileRepo.updateByUserId).not.toHaveBeenCalled();
  });

  it('does not call user-service when no identity field changes', async () => {
    await service.updateProfile(USER_ID, { bio: 'hello' });
    expect(userClient.updateUser).not.toHaveBeenCalled();
  });

  it('stores an uploaded PAN as a pending kyc document', async () => {
    const file = { buffer: Buffer.from('x'), mimetype: 'image/jpeg', originalname: 'pan.jpg' };
    const result = await service.uploadPanCard(USER_ID, file, { docNumber: 'ABCDE1234F' });

    expect(storageService.upload).toHaveBeenCalledWith(file, 'kyc');
    const doc = result.documents.find((d) => d.docType === 'pan');
    expect(doc).toMatchObject({
      docType: 'pan',
      docNumber: 'ABCDE1234F',
      status: 'PENDING',
      file: { url: 'https://cdn.test/kyc/pan.jpg', publicId: 'kyc/pan.jpg' },
    });
    expect(profile.save).toHaveBeenCalled();
  });

  it('resets a rejected PAN to pending on re-upload instead of duplicating it', async () => {
    profile.documents = [
      { docType: 'pan', docNumber: 'ABCDE1234F', status: 'REJECTED', rejectionReason: 'blurry', file: {} },
    ];
    profile.kycStatus = 'REJECTED';
    profile.kycRejectionReason = 'blurry';

    const file = { buffer: Buffer.from('x'), mimetype: 'application/pdf', originalname: 'pan.pdf' };
    const result = await service.uploadPanCard(USER_ID, file, { docNumber: 'ABCDE1234F' });

    expect(result.documents.filter((d) => d.docType === 'pan')).toHaveLength(1);
    expect(result.documents[0].status).toBe('PENDING');
    expect(result.documents[0].rejectionReason).toBeNull();
    expect(result.kycStatus).toBe('PENDING');
  });

  it('refuses to replace an already verified PAN', async () => {
    profile.documents = [{ docType: 'pan', status: 'VERIFIED', file: {} }];
    const file = { buffer: Buffer.from('x'), mimetype: 'image/jpeg', originalname: 'pan.jpg' };
    await expect(service.uploadPanCard(USER_ID, file, { docNumber: 'ABCDE1234F' })).rejects.toThrow(
      /already verified/i,
    );
    expect(storageService.upload).not.toHaveBeenCalled();
  });

  it('requires a file', async () => {
    await expect(service.uploadPanCard(USER_ID, null, {})).rejects.toThrow(/required/i);
  });
});
