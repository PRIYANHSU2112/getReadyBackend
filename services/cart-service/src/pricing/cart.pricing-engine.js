import { PricingEngine } from './pricing.engine.js';

export const CART_VISIT_FEE_WAIVE_THRESHOLD = 999;
export const CART_POINTS_RATE = 0.1;
export const CART_CURRENCY = 'INR';

export function computeCartPricing(cart, options = {}) {
  const items = Array.isArray(cart?.items) ? cart.items : [];
  const benefits = cart?.benefits || {};

  const kitCount = items.length > 0
    ? (Number(cart?.hygieneKit?.count ?? cart?.hygieneKit?.quantity) || 1)
    : (Number(cart?.hygieneKit?.count ?? cart?.hygieneKit?.quantity) || 0);

  const bill = PricingEngine.calculateBill({
    items,
    hygieneKit: {
      count: kitCount,
      unitPrice: options.hygieneKitUnitPrice ?? 49,
    },
    membership: {
      isMember: options.isMember || false,
      optInMembership: Boolean(benefits.membershipOptIn),
      membershipPlan: options.membershipPlan || (benefits.membershipOptIn ? { price: 599, discountPercentage: 15, maxDiscountPerBooking: 500 } : null),
    },
    coupon: {
      couponDiscount: Number(options.couponDiscount) || 0,
      coupon: options.coupon || null,
    },
    points: {
      usePoints: Boolean(benefits.usePoints || benefits.useCredits),
      pointsBalance: Number(options.pointsBalance ?? options.creditsBalance) || 0,
      pointsRedeemRatio: options.pointsRedeemRatio,
      pointsEarnRatio: options.pointsEarnRatio ?? options.pointsRate ?? CART_POINTS_RATE,
      minPointsToRedeem: options.minPointsToRedeem ?? 0,
      maxPointsRedeemPercentage: options.maxPointsRedeemPercentage ?? 100,
    },
    cashback: {
      useCashback: Boolean(benefits.useCashback),
      cashbackBalance: Number(options.cashbackBalance) || 0,
    },
    config: {
      visitFeeThreshold: options.visitFeeWaiveThreshold ?? CART_VISIT_FEE_WAIVE_THRESHOLD,
      currency: options.currency ?? CART_CURRENCY,
    },
  });

  const visitFeeWaiveThreshold = options.visitFeeWaiveThreshold ?? CART_VISIT_FEE_WAIVE_THRESHOLD;
  let upsell = null;
  if (bill.visitFee > 0 && bill.subtotal < visitFeeWaiveThreshold) {
    const amountToWaive = Math.round((visitFeeWaiveThreshold - bill.subtotal) * 100) / 100;
    upsell = {
      amountToWaiveVisitFee: amountToWaive,
      message: `Add ₹${amountToWaive} more to waive the ₹${bill.visitFee} service charge`,
    };
  }

  // Glow Wallet is money, not a discount: it pays part of the bill without changing savings or points.
  const walletDeduction = benefits.useWallet === false
    ? 0
    : Math.round(Math.min(Math.max(0, Number(options.walletBalance) || 0), bill.grandTotal) * 100) / 100;

  return {
    itemsSubtotal: bill.itemsSubtotal,
    hygieneKitTotal: bill.hygieneKitTotal,
    subtotal: bill.subtotal,
    visitFee: bill.visitFee,
    visitFeeWaived: bill.isVisitFeeWaived,
    couponDiscount: bill.couponDiscount,
    pointsDeduction: bill.pointsValueDeducted,
    cashbackDeduction: bill.cashbackDeducted,
    grandTotal: bill.grandTotal,
    walletDeduction,
    payableAmount: Math.round((bill.grandTotal - walletDeduction) * 100) / 100,
    savings: bill.totalSavings,
    earnPoints: bill.earnPoints,
    upsell,
    currency: bill.currency,
    computedAt: options.now ?? bill.computedAt,
  };
}
