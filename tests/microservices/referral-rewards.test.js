// Referral & Earn: referred customer's first eligible completed booking → ₹200 referrer + ₹100 friend, once.
import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { UserService, REFERRAL_PROGRAM } from '../../services/user-service/src/services/user.service.js';
import { WalletService } from '../../services/wallet-service/src/services/wallet.service.js';
import { WalletConsumer } from '../../services/wallet-service/src/events/wallet.consumer.js';
import { resolveAccess, ACCESS } from '../../services/api-gateway/src/middleware/accessPolicy.js';

const REFERRER = '65fc8e129182a1048b111001';
const FRIEND = '65fc8e129182a1048b111002';

describe('user-service: referral reward claim', () => {
  let repo;
  let service;

  beforeEach(() => {
    repo = {
      claimReferralReward: jest.fn().mockResolvedValue({
        referredBy: REFERRER,
        referralReward: { status: 'CLAIMED', referrerAmount: 200, refereeAmount: 100 },
      }),
      referralStats: jest.fn().mockResolvedValue({ invited: 3, successful: 1, pending: 2, referrerEarnings: 200, refereeRewards: 100 }),
    };
    service = new UserService(repo, null, null, null);
  });

  it('uses the configured programme: ₹200 / ₹100 / minimum ₹499', () => {
    expect(REFERRAL_PROGRAM).toEqual({ referrerReward: 200, refereeReward: 100, minBookingValue: 499 });
  });

  it('a booking below the minimum is not eligible and claims nothing', async () => {
    await expect(service.claimReferralReward({ refereeId: FRIEND, bookingId: 'bk1', bookingValue: 498 }))
      .resolves.toEqual({ eligible: false, reason: 'BELOW_MINIMUM' });
    expect(repo.claimReferralReward).not.toHaveBeenCalled();
  });

  it('an eligible booking claims both rewards for the referrer and the friend', async () => {
    const claim = await service.claimReferralReward({ refereeId: FRIEND, bookingId: 'bk1', bookingValue: 499 });
    expect(repo.claimReferralReward).toHaveBeenCalledWith(FRIEND, 'bk1', { referrerAmount: 200, refereeAmount: 100 });
    expect(claim).toMatchObject({ eligible: true, referrerId: REFERRER, refereeId: FRIEND, referrerAmount: 200, refereeAmount: 100 });
  });

  it('not referred, or already rewarded on another booking → not eligible', async () => {
    repo.claimReferralReward.mockResolvedValue(null);
    await expect(service.claimReferralReward({ refereeId: FRIEND, bookingId: 'bk2', bookingValue: 999 }))
      .resolves.toMatchObject({ eligible: false });
  });

  it('stats for the app: invited, successful, pending, earned and the programme', async () => {
    await expect(service.myReferralStats(REFERRER)).resolves.toEqual({
      invited: 3, successful: 1, pending: 2, totalEarned: 200, program: REFERRAL_PROGRAM,
    });
  });
});

describe('wallet-service: paying referral rewards', () => {
  let ledger;
  let walletService;
  let userClient;
  let consumer;

  beforeEach(() => {
    ledger = [];
    const wallet = { _id: 'w', balance: 0, save: jest.fn() };
    walletService = new WalletService(
      { getOrCreateForUser: jest.fn().mockResolvedValue(wallet), save: jest.fn() },
      {
        create: jest.fn().mockImplementation(async (d) => { ledger.push(d); return d; }),
        findBookingTransaction: jest.fn().mockImplementation(async (ref, type, category) =>
          ledger.find((t) => t.referenceId === ref && t.type === type && t.category === category) ?? null),
      },
      {},
      null,
    );
    userClient = {
      claimReferralReward: jest.fn().mockResolvedValue({
        eligible: true, referrerId: REFERRER, refereeId: FRIEND, referrerAmount: 200, refereeAmount: 100,
      }),
      markReferralRewardCredited: jest.fn().mockResolvedValue(undefined),
    };
    consumer = new WalletConsumer({ subscribe: jest.fn() }, walletService, null, userClient);
  });

  it('credits ₹200 to the referrer and ₹100 to the friend, then marks it credited', async () => {
    await consumer.rewardReferral({ bookingId: 'bk1', accountOwnerId: FRIEND, bookingValue: 899 });
    expect(userClient.claimReferralReward).toHaveBeenCalledWith({ refereeId: FRIEND, bookingId: 'bk1', bookingValue: 899 });
    expect(ledger.map((t) => [t.userId, t.amount, t.category])).toEqual([
      [REFERRER, 200, 'REFERRAL_BONUS'],
      [FRIEND, 100, 'REFERRAL_BONUS'],
    ]);
    expect(userClient.markReferralRewardCredited).toHaveBeenCalledWith(FRIEND);
  });

  it('a replayed completion event never pays twice', async () => {
    await consumer.rewardReferral({ bookingId: 'bk1', accountOwnerId: FRIEND, bookingValue: 899 });
    await consumer.rewardReferral({ bookingId: 'bk1', accountOwnerId: FRIEND, bookingValue: 899 });
    expect(ledger).toHaveLength(2);
  });

  it('pays nothing when user-service says the booking is not eligible', async () => {
    userClient.claimReferralReward.mockResolvedValue({ eligible: false, reason: 'BELOW_MINIMUM' });
    await consumer.rewardReferral({ bookingId: 'bk1', accountOwnerId: FRIEND, bookingValue: 100 });
    expect(ledger).toHaveLength(0);
    expect(userClient.markReferralRewardCredited).not.toHaveBeenCalled();
  });
});

describe('gateway: referral routes', () => {
  it('customers read their own stats; the claim is internal; programme stats are admin', () => {
    expect(resolveAccess('GET', '/api/v1/users/me/referrals/stats')).toBe(ACCESS.AUTH);
    expect(resolveAccess('POST', '/api/v1/users/internal/referral-reward/claim')).toBe(ACCESS.ADMIN);
    expect(resolveAccess('GET', '/api/v1/referrals/stats')).toBe(ACCESS.ADMIN);
  });
});
