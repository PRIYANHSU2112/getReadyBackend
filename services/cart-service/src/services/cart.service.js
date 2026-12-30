import mongoose from 'mongoose';
import { AppError, NotFoundError, ValidationError, HttpStatus, ErrorCodes } from '@getready/errors';
import { CartItemType, MAX_ITEM_QUANTITY, CART_CURRENCY } from '../models/cart.model.js';
import { computeCartPricing } from '../pricing/cart.pricing-engine.js';
import { toCartDto } from './cart.mapper.js';
import { membershipClient as defaultMembershipClient } from './membership-client.js';
import { walletClient as defaultWalletClient } from './wallet-client.js';
import { promotionClient as defaultPromotionClient } from './promotion-client.js';

function toObjectId(id) {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  return new mongoose.Types.ObjectId(id);
}

function mediaUrl(media) {
  if (!media) return null;
  if (typeof media === 'string') return media;
  return media.url || null;
}

function resolveServiceBadges(service) {
  if (Array.isArray(service?.badges) && service.badges.length > 0) return service.badges;
  if (service?.isFeatured) return ['Trending'];
  if (Number(service?.ratingAvg) >= 4.8) return ['Top Rated'];
  if (service?.discountedPrice != null && service.discountedPrice < service.price) return ['Popular'];
  return [];
}

function durationLabel(item, fallbackMinutes) {
  const min = item.durationMinMinutes || fallbackMinutes;
  const max = item.durationMaxMinutes;
  return max && max !== min ? `${min}-${max} mins` : `${min} mins`;
}

// Real ratings only: an item without reviews has no rating (no invented 4.8/4.9).
function realRating(item) {
  return item.ratingCount > 0 && item.ratingAvg != null ? Number(item.ratingAvg) : null;
}

function itemsSubtotal(items = []) {
  return items.reduce((sum, item) => {
    const unit = Number(item.snapshot?.unitPrice || 0) + Number(item.snapshot?.extraCharge || 0);
    return sum + unit * (Number(item.quantity) || 0);
  }, 0);
}

/**
 * Coupon, points and cashback are mutually exclusive (one saving per booking, matching
 * the app's single-choice UI). The option selected in this request wins; the others are cleared.
 */
export function resolveBenefitSelection(current = {}, requested = {}) {
  const next = { ...current, ...requested };
  if (typeof next.couponCode === 'string') next.couponCode = next.couponCode.trim().toUpperCase() || null;

  if (requested.couponCode) {
    next.usePoints = false;
    next.useCashback = false;
  } else if (requested.usePoints === true) {
    next.couponCode = null;
    next.useCashback = false;
  } else if (requested.useCashback === true) {
    next.couponCode = null;
    next.usePoints = false;
  }
  return next;
}

export class CartService {
  constructor(
    cartRepository,
    catalogClient,
    redisClient = null,
    membershipClient = defaultMembershipClient,
    walletClient = defaultWalletClient,
    promotionClient = defaultPromotionClient,
  ) {
    this.cartRepository = cartRepository;
    this.catalogClient = catalogClient;
    this.redis = redisClient;
    this.membershipClient = membershipClient;
    this.walletClient = walletClient;
    this.promotionClient = promotionClient;
  }

  async #findCartOrThrow(userId) {
    const cart = await this.cartRepository.findByUserId(userId);
    if (!cart) throw new NotFoundError('Cart not found');
    return cart;
  }

  async #respond(cart, options = {}) {
    const extras = await this.recalculate(cart, options);
    return toCartDto(cart, extras);
  }

  async getCart(userId) {
    let cart = await this.cartRepository.findByUserId(userId);
    if (!cart) {
      cart = await this.cartRepository.createForUser(userId);
    }
    return this.#respond(cart);
  }

  async clearCart(userId) {
    await this.cartRepository.deleteByUserId(userId);
    const newCart = await this.cartRepository.createForUser(userId);
    return toCartDto(newCart);
  }

  async #resolveMembership(cart) {
    try {
      if (cart.benefits?.membershipOptIn) {
        const requestedCode = cart.benefits.membershipPlanCode || 'GLOW_CLUB_MONTHLY';
        return { isMember: false, membershipPlan: await this.membershipClient?.getActivePlan(requestedCode) };
      }
      if (cart.userId) {
        const userSub = await this.membershipClient?.checkUserMembership(cart.userId);
        if (userSub?.isMember || userSub?.hasActiveMembership) {
          return {
            isMember: true,
            membershipPlan: {
              discountPercentage: userSub.discountPercentage || 15,
              maxDiscountPerBooking: userSub.maxDiscountPerBooking || 500,
            },
          };
        }
      }
    } catch {
      // Graceful fallback: price without membership benefits if membership-service is down
    }
    return { isMember: false, membershipPlan: null };
  }

  /**
   * Coupon discount from the Promotion engine (D4). With `strictCoupon` the engine's
   * error is surfaced (the user is applying the code now); otherwise an invalid code
   * simply stops discounting and the reason is reported in `benefits.couponError`.
   */
  async #resolveCoupon(cart, { strictCoupon = false } = {}) {
    const code = cart.benefits?.couponCode;
    if (!code || cart.items.length === 0) return { couponDiscount: 0, couponError: null };

    const items = cart.items.map((item) => ({
      serviceId: String(item.refId),
      name: item.snapshot?.name,
      price: Number(item.snapshot?.unitPrice || 0),
      quantity: item.quantity,
    }));
    try {
      const quote = await this.promotionClient.quoteCart({
        code,
        userId: cart.userId,
        items,
        cartAmount: itemsSubtotal(cart.items),
      });
      return { couponDiscount: Number(quote?.discountAmount || 0), couponError: null };
    } catch (err) {
      if (strictCoupon) throw err;
      return { couponDiscount: 0, couponError: err.message };
    }
  }

  async recalculate(cart, options = {}) {
    const [{ isMember, membershipPlan }, kit, balances, rules, coupon] = await Promise.all([
      this.#resolveMembership(cart),
      this.catalogClient.getDefaultHygieneKit ? this.catalogClient.getDefaultHygieneKit() : null,
      cart.userId ? this.walletClient?.getBalances(cart.userId) : null,
      this.walletClient?.getLoyaltyRules(),
      this.#resolveCoupon(cart, options),
    ]);

    const pricingOptions = {
      currency: CART_CURRENCY,
      isMember,
      membershipPlan,
      couponDiscount: coupon.couponDiscount,
      pointsBalance: balances?.points ?? 0,
      cashbackBalance: balances?.cashbackBalance ?? 0,
      walletBalance: balances?.balance ?? 0,
    };
    if (kit?.price != null) pricingOptions.hygieneKitUnitPrice = Number(kit.price);
    if (rules) {
      pricingOptions.pointsRedeemRatio = Number(rules.redeemRatio);
      pricingOptions.pointsEarnRatio = Number(rules.earnRatio);
      pricingOptions.minPointsToRedeem = Number(rules.minPointsToRedeem || 0);
      pricingOptions.maxPointsRedeemPercentage = Number(rules.maxRedeemPercentage ?? 100);
    }

    cart.pricing = computeCartPricing(cart, pricingOptions);
    await this.cartRepository.save(cart);

    return {
      pointsBalance: balances?.points ?? 0,
      cashbackBalance: balances?.cashbackBalance ?? 0,
      walletBalance: balances?.balance ?? 0,
      couponError: coupon.couponError,
      hygieneKitMeta: kit ? { title: kit.title, price: kit.price, isDefault: kit.isDefault } : null,
    };
  }

  async #buildLine(itemType, refId, selectedServiceIds = []) {
    if (itemType === CartItemType.SERVICE) {
      const service = await this.catalogClient.getServiceById(refId);
      return {
        snapshot: {
          name: service.name,
          thumbnail: mediaUrl(service.thumbnail) || mediaUrl(service.images?.[0]),
          durationLabel: durationLabel(service, 30),
          badges: resolveServiceBadges(service),
          unitPrice: Number(service.discountedPrice ?? service.price ?? 0),
          mrp: Number(service.price ?? service.discountedPrice ?? 0),
          rating: realRating(service),
          homeVisitFee: Number(service.homeVisitFee || 0),
          extraCharge: 0,
        },
        packageMeta: null,
        selectedServices: [],
      };
    }

    if (itemType === CartItemType.PACKAGE) {
      const pkg = await this.catalogClient.getPackageById(refId);
      const packageItems = Array.isArray(pkg.items) ? pkg.items : [];
      const isCustom = pkg.packageType === 'CUSTOM';
      let defaults = packageItems.filter((i) => i.isMandatory || i.isDefaultSelected !== false);
      if (isCustom) {
        // Custom package: the customer must pick exactly `selectCount` of the eligible services.
        const required = Number(pkg.selectCount) || 0;
        const ids = [...new Set((selectedServiceIds || []).map(String))];
        const byId = new Map(packageItems.map((i) => [String(i.serviceId?._id || i.serviceId), i]));
        if (ids.some((id) => !byId.has(id))) {
          throw new AppError('Selected services must belong to the package', HttpStatus.BAD_REQUEST, ErrorCodes.CART_INVALID_SELECTION);
        }
        if (ids.length !== required) {
          throw new AppError(`Select exactly ${required} services`, HttpStatus.BAD_REQUEST, ErrorCodes.CART_INVALID_SELECTION);
        }
        defaults = ids.map((id) => byId.get(id));
      }
      return {
        snapshot: {
          name: pkg.name,
          thumbnail: mediaUrl(pkg.thumbnail) || mediaUrl(pkg.images?.[0]),
          durationLabel: durationLabel(pkg, 60),
          badges: pkg.badges || [],
          unitPrice: Number(pkg.discountedPrice ?? pkg.price ?? 0),
          mrp: Number(pkg.originalPrice ?? pkg.price ?? 0),
          rating: realRating(pkg),
          homeVisitFee: Number(pkg.homeVisitFee || 0),
          extraCharge: 0,
        },
        packageMeta: {
          subtitle: pkg.subtitle || `${packageItems.length} services`,
          packageType: isCustom ? 'CUSTOM' : 'FIXED',
          selectCount: isCustom ? Number(pkg.selectCount) || null : null,
          selectionRule: {
            minSelect: pkg.minSelectCount || 1,
            maxSelect: pkg.maxSelectCount || packageItems.length || 1,
          },
        },
        selectedServices: defaults.map((i) => ({
          serviceId: i.serviceId?._id || i.serviceId,
          name: i.name || 'Service',
          durationMin: i.durationMinMinutes ?? null,
        })),
      };
    }

    throw new ValidationError('Invalid itemType');
  }

  async addItem(userId, { itemType, refId, quantity = 1, forMemberId = null, selectedServiceIds = [] }) {
    let cart = await this.cartRepository.findByUserId(userId);
    if (!cart) {
      cart = await this.cartRepository.createForUser(userId);
    }

    const { snapshot, packageMeta, selectedServices } = await this.#buildLine(itemType, refId, selectedServiceIds);

    const isCustomLine = packageMeta?.packageType === 'CUSTOM';
    const selectionKey = (list) => (list || []).map((s) => String(s.serviceId)).sort().join(',');
    const existingIndex = cart.items.findIndex(
      (item) =>
        item.itemType === itemType &&
        String(item.refId) === String(refId) &&
        String(item.forMemberId || '') === String(forMemberId || '') &&
        // Custom packages with different picks are separate lines.
        (!isCustomLine || selectionKey(item.selectedServices) === selectionKey(selectedServices)),
    );

    if (existingIndex > -1) {
      const newQty = cart.items[existingIndex].quantity + quantity;
      if (newQty > MAX_ITEM_QUANTITY) {
        throw new ValidationError(`Maximum quantity is ${MAX_ITEM_QUANTITY}`);
      }
      cart.items[existingIndex].quantity = newQty;
      cart.items[existingIndex].snapshot = snapshot;
    } else {
      cart.items.push({
        itemType,
        refId: toObjectId(refId),
        quantity,
        snapshot,
        packageMeta,
        selectedServices,
        forMemberId: toObjectId(forMemberId),
      });
    }

    return this.#respond(cart);
  }

  async updateItemQuantity(userId, lineId, quantity) {
    const cart = await this.#findCartOrThrow(userId);

    const itemIndex = cart.items.findIndex((item) => String(item._id) === String(lineId));
    if (itemIndex === -1) throw new NotFoundError('Cart item not found');

    if (quantity <= 0) {
      cart.items.splice(itemIndex, 1);
    } else if (quantity > MAX_ITEM_QUANTITY) {
      throw new ValidationError(`Maximum quantity is ${MAX_ITEM_QUANTITY}`);
    } else {
      cart.items[itemIndex].quantity = quantity;
    }

    return this.#respond(cart);
  }

  async removeItem(userId, lineId) {
    return this.updateItemQuantity(userId, lineId, 0);
  }

  async updateInstructions(userId, specialInstructions) {
    const cart = await this.#findCartOrThrow(userId);
    cart.specialInstructions = specialInstructions;
    return this.#respond(cart);
  }

  async updateBenefits(userId, benefits) {
    const cart = await this.#findCartOrThrow(userId);
    const current = typeof cart.benefits?.toObject === 'function' ? cart.benefits.toObject() : (cart.benefits || {});
    cart.benefits = resolveBenefitSelection(current, benefits);
    // The user is applying a code right now: surface the Promotion engine's reason if it fails.
    return this.#respond(cart, { strictCoupon: Boolean(benefits.couponCode) });
  }

  async updateHygieneKit(userId, count) {
    const cart = await this.#findCartOrThrow(userId);
    cart.hygieneKit = {
      hygieneKitId: cart.hygieneKit?.hygieneKitId || null,
      count: Math.max(1, count),
    };
    return this.#respond(cart);
  }

  async syncCart(userId, items = []) {
    let cart = await this.cartRepository.findByUserId(userId);
    if (!cart) {
      cart = await this.cartRepository.createForUser(userId);
    }
    // Persist the empty cart first; addItem reloads the cart from storage.
    cart.items = [];
    await this.cartRepository.save(cart);
    for (const item of items) {
      await this.addItem(userId, item);
    }
    return this.getCart(userId);
  }

  async updatePackageSelections(userId, lineId, selectedServices = []) {
    const cart = await this.#findCartOrThrow(userId);

    const item = cart.items.find((i) => String(i._id) === String(lineId));
    if (!item) throw new NotFoundError('Cart item not found');
    if (item.itemType !== CartItemType.PACKAGE) {
      throw new AppError('Only package items have selectable services', HttpStatus.BAD_REQUEST, ErrorCodes.CART_INVALID_SELECTION);
    }

    // Selections must come from the package itself, within its min/max rule.
    const pkg = await this.catalogClient.getPackageById(item.refId);
    const packageItems = new Map((pkg.items || []).map((i) => [String(i.serviceId?._id || i.serviceId), i]));
    const requestedIds = [...new Set(selectedServices.map((s) => String(s.serviceId)))];
    const unknown = requestedIds.filter((id) => !packageItems.has(id));
    if (unknown.length > 0) {
      throw new AppError('Selected services must belong to the package', HttpStatus.BAD_REQUEST, ErrorCodes.CART_INVALID_SELECTION);
    }
    const missingMandatory = [...packageItems.entries()].filter(([id, i]) => i.isMandatory && !requestedIds.includes(id));
    if (missingMandatory.length > 0) {
      throw new AppError('Mandatory package services cannot be removed', HttpStatus.BAD_REQUEST, ErrorCodes.CART_INVALID_SELECTION);
    }
    const min = pkg.minSelectCount || 1;
    const max = pkg.maxSelectCount || packageItems.size || 1;
    if (requestedIds.length < min || requestedIds.length > max) {
      throw new AppError(`Select between ${min} and ${max} services`, HttpStatus.BAD_REQUEST, ErrorCodes.CART_INVALID_SELECTION);
    }

    item.selectedServices = requestedIds.map((id) => {
      const pkgItem = packageItems.get(id);
      return { serviceId: id, name: pkgItem.name || 'Service', durationMin: pkgItem.durationMinMinutes ?? null };
    });
    return this.#respond(cart);
  }

  async updateRecipient(userId, lineId, forMemberId) {
    const cart = await this.#findCartOrThrow(userId);

    const item = cart.items.find((i) => String(i._id) === String(lineId));
    if (!item) throw new NotFoundError('Cart item not found');

    item.forMemberId = toObjectId(forMemberId);
    return this.#respond(cart);
  }

  async bookForOthers(userId, { memberId }) {
    const cart = await this.#findCartOrThrow(userId);

    const targetMemberId = toObjectId(memberId);
    for (const item of cart.items) {
      item.forMemberId = targetMemberId;
    }
    return this.#respond(cart);
  }
}
