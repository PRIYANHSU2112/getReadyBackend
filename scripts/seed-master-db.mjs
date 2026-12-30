/**
 * =============================================================================
 * GETREADY MASTER DATABASE SEED SCRIPT (seed-master-db.mjs)
 * Populates comprehensive, realistic, cross-service production-ready data for:
 *   1. Customer App (getReadyApp)
 *   2. Beautician Partner App (beauticianApp)
 *   3. Admin Panel (Admin)
 *
 * Usage:
 *   node scripts/seed-master-db.mjs
 * =============================================================================
 */

import dotenv from 'dotenv';
dotenv.config();

import mongoose from 'mongoose';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';

const mongoUri = process.env.DATABASE_URI;
if (!mongoUri) {
  console.error('[ERROR]: DATABASE_URI is required in environment.');
  process.exit(1);
}

// Coordinates around Bhopal central for realistic geolocation queries
const BHOPAL_LAT = 23.2599;
const BHOPAL_LNG = 77.4126;

function getRandomLocation(radiusInKm = 6) {
  const radiusInDegrees = radiusInKm / 111;
  const u = Math.random();
  const v = Math.random();
  const w = radiusInDegrees * Math.sqrt(u);
  const t = 2 * Math.PI * v;
  const latOffset = w * Math.cos(t);
  const lngOffset = (w * Math.sin(t)) / Math.cos(BHOPAL_LAT * (Math.PI / 180));
  return [Number((BHOPAL_LNG + lngOffset).toFixed(6)), Number((BHOPAL_LAT + latOffset).toFixed(6))];
}

async function main() {
  console.log('--------------------------------------------------');
  console.log('Connecting to MongoDB Atlas Cluster...');
  await mongoose.connect(mongoUri);
  console.log(`Connected to Database: ${mongoose.connection.name}`);
  console.log('--------------------------------------------------');

  const db = mongoose.connection.db;
  const hashedPassword = await bcrypt.hash('Admin@123', 10);
  const customerPassword = await bcrypt.hash('User@123', 10);

  // =========================================================================
  // 1. RBAC ROLES & PERMISSIONS
  // =========================================================================
  console.log('1. Seeding RBAC Permissions & Roles...');
  const permissionsList = [
    // Users
    { key: 'users:read', name: 'View Users', module: 'users', action: 'read' },
    { key: 'users:write', name: 'Create/Edit Users', module: 'users', action: 'write' },
    { key: 'users:delete', name: 'Delete Users', module: 'users', action: 'delete' },
    { key: 'users:export', name: 'Export Users', module: 'users', action: 'export' },
    // Beauticians & KYC
    { key: 'beauticians:read', name: 'View Beauticians', module: 'beauticians', action: 'read' },
    { key: 'beauticians:write', name: 'Edit Beauticians', module: 'beauticians', action: 'write' },
    { key: 'beauticians:approve', name: 'Approve Beauticians', module: 'beauticians', action: 'approve' },
    { key: 'beauticians:delete', name: 'Delete Beauticians', module: 'beauticians', action: 'delete' },
    { key: 'kyc:review', name: 'Review KYC Docs', module: 'kyc', action: 'review' },
    { key: 'kyc:approve', name: 'Approve KYC', module: 'kyc', action: 'approve' },
    { key: 'kyc:reject', name: 'Reject KYC', module: 'kyc', action: 'reject' },
    // Catalog & Services
    { key: 'catalog:read', name: 'View Catalog', module: 'catalog', action: 'read' },
    { key: 'catalog:write', name: 'Edit Catalog', module: 'catalog', action: 'write' },
    { key: 'catalog:delete', name: 'Delete Catalog', module: 'catalog', action: 'delete' },
    { key: 'catalog:approve', name: 'Approve Services', module: 'catalog', action: 'approve' },
    // Bookings & Dispatch
    { key: 'bookings:read', name: 'View Bookings', module: 'bookings', action: 'read' },
    { key: 'bookings:write', name: 'Edit Bookings', module: 'bookings', action: 'write' },
    { key: 'bookings:assign', name: 'Assign Beauticians', module: 'bookings', action: 'assign' },
    { key: 'bookings:cancel', name: 'Cancel Bookings', module: 'bookings', action: 'cancel' },
    { key: 'calendar:read', name: 'View Calendar', module: 'calendar', action: 'read' },
    // Finance & Wallets
    { key: 'finance:read', name: 'View Finance', module: 'finance', action: 'read' },
    { key: 'finance:payout', name: 'Process Payouts', module: 'finance', action: 'payout' },
    { key: 'finance:refund', name: 'Issue Refunds', module: 'finance', action: 'refund' },
    { key: 'wallets:manage', name: 'Manage Wallets', module: 'wallets', action: 'manage' },
    // Marketing & Content
    { key: 'marketing:read', name: 'View Marketing', module: 'marketing', action: 'read' },
    { key: 'marketing:write', name: 'Create Campaigns', module: 'marketing', action: 'write' },
    { key: 'coupons:manage', name: 'Manage Coupons', module: 'coupons', action: 'manage' },
    { key: 'memberships:manage', name: 'Manage Memberships', module: 'memberships', action: 'manage' },
    { key: 'content:manage', name: 'Manage Content & CMS', module: 'content', action: 'manage' },
    // Support & Tickets
    { key: 'support:read', name: 'View Support Tickets', module: 'support', action: 'read' },
    { key: 'support:reply', name: 'Reply to Tickets', module: 'support', action: 'reply' },
    { key: 'support:resolve', name: 'Resolve Tickets', module: 'support', action: 'resolve' },
    // System & Settings
    { key: 'settings:manage', name: 'Manage Settings', module: 'settings', action: 'manage' },
    { key: 'analytics:read', name: 'View Analytics', module: 'analytics', action: 'read' },
    { key: 'audit:read', name: 'View Audit Logs', module: 'audit', action: 'read' },
  ];

  for (const perm of permissionsList) {
    await db.collection('permissions').findOneAndUpdate(
      { key: perm.key },
      { $set: { ...perm, isSystem: true, isActive: true, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
  }

  const allPermKeys = permissionsList.map((p) => p.key);
  const rolesList = [
    {
      slug: 'super_admin',
      name: 'Super Admin',
      description: 'Full system access — all permissions + bypass guard',
      permissions: allPermKeys,
      isSuperAdmin: true,
      isSystem: true,
      isActive: true,
    },
    {
      slug: 'admin',
      name: 'Operations Admin',
      description: 'Day-to-day operations, beautician fleet, dispatch and catalog management',
      permissions: allPermKeys.filter((k) => !k.startsWith('settings:')),
      isSuperAdmin: false,
      isSystem: true,
      isActive: true,
    },
    {
      slug: 'finance_manager',
      name: 'Finance Manager',
      description: 'Handles payouts, refunds, wallet reconciliations and financial reports',
      permissions: ['finance:read', 'finance:payout', 'finance:refund', 'wallets:manage', 'analytics:read', 'bookings:read'],
      isSuperAdmin: false,
      isSystem: true,
      isActive: true,
    },
    {
      slug: 'support_agent',
      name: 'Customer Support Representative',
      description: 'Manages support tickets, user inquiries, and booking status assistance',
      permissions: ['support:read', 'support:reply', 'support:resolve', 'users:read', 'bookings:read'],
      isSuperAdmin: false,
      isSystem: true,
      isActive: true,
    },
    {
      slug: 'beautician',
      name: 'Beautician Partner',
      description: 'Beautician service partner role',
      permissions: ['calendar:read'],
      isSuperAdmin: false,
      isSystem: true,
      isActive: true,
    },
    {
      slug: 'customer',
      name: 'Customer',
      description: 'Standard consumer user role',
      permissions: [],
      isSuperAdmin: false,
      isSystem: true,
      isActive: true,
    },
  ];

  for (const role of rolesList) {
    await db.collection('roles').findOneAndUpdate(
      { slug: role.slug },
      { $set: { ...role, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
  }

  // =========================================================================
  // 2. SEED SUPER ADMIN USER
  // =========================================================================
  console.log('2. Seeding Super Admin user (admin@getready.com)...');
  await db.collection('users').findOneAndUpdate(
    { email: 'admin@getready.com' },
    {
      $set: {
        name: 'GetReady Super Admin',
        email: 'admin@getready.com',
        phone: '9999900000',
        password: hashedPassword,
        role: 'super_admin',
        isActive: true,
        status: 'ACTIVE',
        deletedAt: null,
        emailVerifiedAt: new Date(),
        phoneVerifiedAt: new Date(),
        userNumber: 'GRUSR000001',
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date(), referralCode: 'ADMIN01' },
    },
    { upsert: true }
  );

  // =========================================================================
  // 3. SEED COMPANY INFO & SYSTEM POLICIES
  // =========================================================================
  console.log('3. Seeding Company Info & Policies...');
  await db.collection('companies').findOneAndUpdate(
    { key: 'default' },
    {
      $set: {
        key: 'default',
        legalName: 'GetReady Beauty Tech Private Limited',
        brandName: 'GET READY',
        cin: 'U74999MP2024PTC189012',
        gstin: '23ABCDE1234F1Z5',
        pan: 'ABCDE1234F',
        foundingYear: 2024,
        supportEmail: 'support@getready.com',
        businessEmail: 'partner@getready.com',
        pressEmail: 'media@getready.com',
        supportPhone: '+91 98765 43210',
        businessPhone: '+91 755 4567890',
        whatsappNumber: '+91 98765 43210',
        workingHours: 'Monday – Sunday: 8:00 AM – 9:00 PM IST',
        registeredAddress: {
          street: 'Plot 14, Commercial Zone, MP Nagar Zone-II',
          city: 'Bhopal',
          state: 'Madhya Pradesh',
          postalCode: '462011',
          country: 'India',
        },
        corporateAddress: {
          street: 'Suite 402, Signature Corporate Hub, Arera Colony',
          city: 'Bhopal',
          state: 'Madhya Pradesh',
          postalCode: '462016',
          country: 'India',
        },
        grievanceOfficer: {
          name: 'Arjun Verma',
          designation: 'Head of Customer Experience & Grievances',
          email: 'grievance@getready.com',
          phone: '+91 755 4567899',
          address: 'Suite 402, Signature Corporate Hub, Arera Colony, Bhopal, MP 462016',
        },
        policies: {
          termsAndConditions:
            '## Terms and Conditions\n\nWelcome to GET READY. By using our doorstep salon and beauty services, you agree to these Terms. All beauticians are certified, verified independent professionals. Clean tools and hygiene kits are mandatory for every service.',
          privacyPolicy:
            '## Privacy Policy\n\nGET READY respects your privacy. We collect minimal personal data including name, phone number, and address strictly to fulfill bookings and process secure payments.',
          cancellationPolicy:
            '## Cancellation Policy\n\n- Free cancellations up to 6 hours before scheduled time.\n- Nominal ₹100 fee if cancelled between 2 to 6 hours.\n- Cancellations within 2 hours incur a ₹200 fee.\n- 100% fee waived if beautician is delayed by over 15 minutes.',
          refundPolicy:
            '## Refund Policy\n\nEligible refunds are processed back to the original payment source within 3-5 business days or instantly credited to your GetReady Wallet.',
        },
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true }
  );

  // =========================================================================
  // 4. SEED BOOKING SETTINGS
  // =========================================================================
  console.log('4. Seeding Booking Settings...');
  await db.collection('bookingsettings').findOneAndUpdate(
    { key: 'default' },
    {
      $set: {
        key: 'default',
        multipleBeauticianEnabled: true,
        maxBeauticiansPerBooking: 3,
        maxCustomersPerBeautician: 4,
        maxServicesPerBeautician: 10,
        maxDurationPerBeauticianMinutes: 240,
        manualAssignmentEnabled: true,
        autoAssignmentEnabled: true,
        serviceUpgradeEnabled: true,
        minUpgradeDifference: 100,
        maxUpgradeDifference: 500,
        hygieneKitMandatory: true,
        hygieneKitPrice: 49,
        hygieneKitDefaultQuantity: 1,
        hygieneKitTitle: 'Safety & Hygiene Sealed Kit',
        hygieneKitDescription: 'Sterilized single-use disposable cape, sanitizing wipes, biodegradable spatulas and tools.',
        hygieneKitIncludedItems: [
          'Disposable bed sheet & waterproof salon cape',
          'Sterilized manicure/pedicure wooden buffer & filer',
          'Hospital-grade 70% IPA sanitizing surface wipes',
          'Biodegradable waxing spatulas & disposable gloves',
        ],
        instantServiceEnabled: true,
        instantServiceMembersOnly: false,
        instantServiceMaxLeadTimeMinutes: 30,
        instantServiceNoticeMessage: 'Express Doorstep Beauty – Beautician reaches your location in as fast as 30 minutes!',
        cancellationPolicy: {
          freeBeforeHours: 6,
          tier1Hours: 2,
          tier1Fee: 100,
          tier2Fee: 200,
        },
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true }
  );

  // =========================================================================
  // 5. SEED PAYOUT CONFIG & LOYALTY RULES
  // =========================================================================
  console.log('5. Seeding Payout Config & Loyalty Rules...');
  await db.collection('payoutconfigs').findOneAndUpdate(
    {},
    {
      $set: {
        minWithdrawalAmount: 100,
        maxWithdrawalAmount: 50000,
        defaultCommissionPercentage: 10,
        dailyWithdrawalLimit: 25000,
        allowUpiPayout: true,
        allowBankPayout: true,
        autoApproveBelowAmount: 500,
        notes: 'Production Payout Rules: Minimum withdrawal ₹100, bank transfer and instant UPI enabled.',
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true }
  );

  await db.collection('loyaltyrules').findOneAndUpdate(
    {},
    {
      $set: {
        earnRatio: 0.1, // Earn 10% points on bookings
        redeemRatio: 0.1, // 10 points = ₹1
        minPointsToRedeem: 100,
        maxRedeemPercentage: 50,
        isActive: true,
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true }
  );

  // =========================================================================
  // 6. SEED HYGIENE KITS
  // =========================================================================
  console.log('6. Seeding Hygiene Kits...');
  const hygieneKitDefs = [
    {
      title: 'Safety & Hygiene Standard Kit',
      description: 'Single-use salon sheet, disposable cape, sanitizing wipes, wooden wax spatulas and nitrile gloves.',
      price: 49,
      items: [
        'Disposable Bed Sheet & Client Cape',
        'Sterilized Wooden Waxing Spatulas (x4)',
        'Medical Grade 70% Alcohol Sanitizing Wipes',
        'Single-Use Nitrile Gloves & Face Mask',
      ],
      isDefault: true,
      status: 'ACTIVE',
      isActive: true,
      thumbnail: { url: 'https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=300&auto=format&fit=crop&q=80' },
    },
    {
      title: 'Luxury Sterile Diamond Hygiene Kit',
      description: 'Premium organic cotton disposable linens, sterilized stainless kit, lavender aromatherapy sanitizer.',
      price: 99,
      items: [
        'Luxury Organic Cotton Disposable Linen Set',
        'Sterilized Manicure & Pedicure Tools Kit',
        'Organic Lavender Essence Sanitizing Mist',
        'Biodegradable Apron & Headband',
      ],
      isDefault: false,
      status: 'ACTIVE',
      isActive: true,
      thumbnail: { url: 'https://images.unsplash.com/photo-1607613009820-a29f7bb81c04?w=300&auto=format&fit=crop&q=80' },
    },
  ];

  for (const kit of hygieneKitDefs) {
    await db.collection('hygienekits').findOneAndUpdate(
      { title: kit.title },
      { $set: { ...kit, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
  }

  // =========================================================================
  // 7. SEED FILTERS & FILTER VALUES
  // =========================================================================
  console.log('7. Seeding Filters & Values...');
  const filtersData = [
    {
      name: 'Gender',
      slug: 'gender',
      displayType: 'chips',
      selectionType: 'single',
      displayOrder: 1,
      isActive: true,
      values: ['Female', 'Unisex', 'Male'],
    },
    {
      name: 'Price Range',
      slug: 'price-range',
      displayType: 'chips',
      selectionType: 'single',
      displayOrder: 2,
      isActive: true,
      values: ['Under ₹999', '₹1,000 – ₹2,499', '₹2,500 – ₹4,999', 'Above ₹5,000'],
    },
    {
      name: 'Duration',
      slug: 'duration',
      displayType: 'chips',
      selectionType: 'single',
      displayOrder: 3,
      isActive: true,
      values: ['Under 45 mins', '45 – 90 mins', '90+ mins'],
    },
    {
      name: 'Rating',
      slug: 'rating',
      displayType: 'chips',
      selectionType: 'single',
      displayOrder: 4,
      isActive: true,
      values: ['4.5★ & Above', '4.8★ & Above'],
    },
  ];

  for (const f of filtersData) {
    const filterRes = await db.collection('filters').findOneAndUpdate(
      { slug: f.slug },
      {
        $set: {
          name: f.name,
          slug: f.slug,
          displayType: f.displayType,
          selectionType: f.selectionType,
          displayOrder: f.displayOrder,
          isActive: f.isActive,
          deletedAt: null,
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true, returnDocument: 'after' }
    );
    const filterId = filterRes?._id || filterRes?.value?._id;

    for (let idx = 0; idx < f.values.length; idx += 1) {
      const val = f.values[idx];
      await db.collection('filtervalues').findOneAndUpdate(
        { filterId, value: val.toLowerCase().replace(/[^a-z0-9]/g, '-') },
        {
          $set: {
            filterId,
            label: val,
            value: val.toLowerCase().replace(/[^a-z0-9]/g, '-'),
            displayOrder: idx + 1,
            isActive: true,
            deletedAt: null,
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true }
      );
    }
  }

  // =========================================================================
  // 8. SEED CATEGORIES (10 CATEGORIES)
  // =========================================================================
  console.log('8. Seeding Categories...');
  const categoryDefs = [
    {
      name: 'Facial & Skincare',
      slug: 'facial-skincare',
      description: 'Diamond microdermabrasion, hydra facials, anti-tan herbal peels, and fruit radiance therapies',
      displayOrder: 1,
      isActive: true,
      image: { url: 'https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=500&auto=format&fit=crop&q=80' },
      icon: 'sparkles',
    },
    {
      name: 'Hair Styling & Spa',
      slug: 'hair-styling',
      description: 'Designer haircuts, blow-dry styling, Moroccan argan hair spas, keratin infusions, and global coloring',
      displayOrder: 2,
      isActive: true,
      image: { url: 'https://images.unsplash.com/photo-1560066984-138dadb4c035?w=500&auto=format&fit=crop&q=80' },
      icon: 'scissors',
    },
    {
      name: 'Waxing & Threading',
      slug: 'waxing-threading',
      description: 'Painless Italian Rica white chocolate waxing, soothing honey roll-ons, and high-definition eyebrow shaping',
      displayOrder: 3,
      isActive: true,
      image: { url: 'https://images.unsplash.com/photo-1516975080664-ed2fc6a32937?w=500&auto=format&fit=crop&q=80' },
      icon: 'zap',
    },
    {
      name: 'Bridal & Party Makeup',
      slug: 'bridal-makeup',
      description: 'High-definition HD airbrush bridal makeup, cocktail party glam, sangeet looks, and pre-wedding styling',
      displayOrder: 4,
      isActive: true,
      image: { url: 'https://images.unsplash.com/photo-1487412720507-e7ab37603c6f?w=500&auto=format&fit=crop&q=80' },
      icon: 'crown',
    },
    {
      name: 'Nails & Pedicure',
      slug: 'nails-pedicure',
      description: 'Luxury rose petal foot spa, crystal gel polish extensions, chrome finishes, and paraffin manicure',
      displayOrder: 5,
      isActive: true,
      image: { url: 'https://images.unsplash.com/photo-1604654894610-df63bc536371?w=500&auto=format&fit=crop&q=80' },
      icon: 'hand',
    },
    {
      name: 'Massage & Wellness',
      slug: 'massage-wellness',
      description: 'Full body Swedish aromatherapy massage, deep tissue destress therapy, hot stone relaxation, and foot reflexology',
      displayOrder: 6,
      isActive: true,
      image: { url: 'https://images.unsplash.com/photo-1544161515-4ab6ce6db874?w=500&auto=format&fit=crop&q=80' },
      icon: 'heart',
    },
    {
      name: 'De-Tan & Bleach',
      slug: 'detan-bleach',
      description: 'Sara herbal tan removal, milk & honey skin bleaching, glowing anti-pollution oxygen packs',
      displayOrder: 7,
      isActive: true,
      image: { url: 'https://images.unsplash.com/photo-1512290900672-1f02f43cb8d2?w=500&auto=format&fit=crop&q=80' },
      icon: 'sun',
    },
    {
      name: 'Eye & Brow Care',
      slug: 'eye-brow-care',
      description: 'Brow lamination, dark circle cooling therapy, collagen eye patches, and precision shaping',
      displayOrder: 8,
      isActive: true,
      image: { url: 'https://images.unsplash.com/photo-1583001931096-959e9a1a6223?w=500&auto=format&fit=crop&q=80' },
      icon: 'eye',
    },
    {
      name: 'Pre-Bridal Rituals',
      slug: 'pre-bridal-rituals',
      description: 'Complete head-to-toe pre-wedding transformation rituals with full body polishing and gold therapy',
      displayOrder: 9,
      isActive: true,
      image: { url: 'https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?w=500&auto=format&fit=crop&q=80' },
      icon: 'star',
    },
    {
      name: "Men's Grooming",
      slug: 'mens-grooming',
      description: 'Beard trimming & styling, charcoal detox facials, stress relief head massage, and mani-pedi care',
      displayOrder: 10,
      isActive: true,
      image: { url: 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?w=500&auto=format&fit=crop&q=80' },
      icon: 'user',
    },
  ];

  const categoryMap = new Map();
  for (const cat of categoryDefs) {
    const existing = await db.collection('categories').findOneAndUpdate(
      { slug: cat.slug },
      { $set: { ...cat, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true, returnDocument: 'after' }
    );
    categoryMap.set(cat.slug, existing?._id || existing?.value?._id);
  }
  console.log(`Categories ready: ${categoryMap.size}`);

  // =========================================================================
  // 9. SEED SERVICES (24+ SERVICES ACROSS ALL CATEGORIES)
  // =========================================================================
  console.log('9. Seeding Services...');
  const serviceDefs = [
    // Facial & Skincare
    {
      name: 'Diamond Glow Radiance Facial',
      slug: 'diamond-glow-radiance-facial',
      categorySlug: 'facial-skincare',
      description: 'Exfoliating diamond micro-dermabrasion with active vitamin C infusion for instant wedding glow.',
      price: 1999,
      discountedPrice: 1599,
      durationMinMinutes: 60,
      durationMaxMinutes: 75,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.95,
      ratingCount: 182,
      images: [{ url: 'https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=400&auto=format&fit=crop&q=80' }],
    },
    {
      name: 'Hydra Deep Moisture Cleanse',
      slug: 'hydra-deep-moisture-cleanse',
      categorySlug: 'facial-skincare',
      description: '4-step vortex hydra cleansing targeting deep blackheads, dehydration, and uneven texture.',
      price: 1499,
      discountedPrice: 1199,
      durationMinMinutes: 45,
      durationMaxMinutes: 60,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.88,
      ratingCount: 145,
      images: [{ url: 'https://images.unsplash.com/photo-1512290900672-1f02f43cb8d2?w=400&auto=format&fit=crop&q=80' }],
    },
    {
      name: 'O3+ Bridal Radiance Power Mask',
      slug: 'o3-bridal-radiance-power-mask',
      categorySlug: 'facial-skincare',
      description: 'Ultra-brightening oxygen therapy facial specially formulated for celebrations and luxury bridal events.',
      price: 2499,
      discountedPrice: 1999,
      durationMinMinutes: 75,
      durationMaxMinutes: 90,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.96,
      ratingCount: 96,
      images: [{ url: 'https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?w=400&auto=format&fit=crop&q=80' }],
    },
    // Hair Styling & Spa
    {
      name: 'Moroccan Argan Oil Hair Spa',
      slug: 'moroccan-argan-oil-hair-spa',
      categorySlug: 'hair-styling',
      description: 'Intense micro-mist steam conditioning with pure Moroccan argan elixir for silky, manageable hair.',
      price: 1799,
      discountedPrice: 1399,
      durationMinMinutes: 60,
      durationMaxMinutes: 75,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.89,
      ratingCount: 120,
      images: [{ url: 'https://images.unsplash.com/photo-1560066984-138dadb4c035?w=400&auto=format&fit=crop&q=80' }],
    },
    {
      name: 'Keratin Protein Hair Smoothing',
      slug: 'keratin-protein-hair-smoothing',
      categorySlug: 'hair-styling',
      description: 'Frizz-free smoothing therapy restoring split ends, thermal resistance, and long-lasting glass gloss.',
      price: 3499,
      discountedPrice: 2899,
      durationMinMinutes: 90,
      durationMaxMinutes: 120,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.92,
      ratingCount: 88,
      images: [{ url: 'https://images.unsplash.com/photo-1527799820374-dcf8d9d4a388?w=400&auto=format&fit=crop&q=80' }],
    },
    // Waxing & Threading
    {
      name: 'Rica White Chocolate Waxing (Full Body)',
      slug: 'rica-white-chocolate-waxing-full-body',
      categorySlug: 'waxing-threading',
      description: 'Painless liposoluble Italian wax with soothing aloe vera oil for ultra-soft, hair-free skin.',
      price: 1899,
      discountedPrice: 1499,
      durationMinMinutes: 60,
      durationMaxMinutes: 75,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.91,
      ratingCount: 240,
      images: [{ url: 'https://images.unsplash.com/photo-1516975080664-ed2fc6a32937?w=400&auto=format&fit=crop&q=80' }],
    },
    {
      name: 'Honey Waxing (Full Arms & Legs + Underarms)',
      slug: 'honey-waxing-full-arms-legs',
      categorySlug: 'waxing-threading',
      description: 'Traditional soothing natural honey wax combo for smooth, refreshed skin at everyday value.',
      price: 999,
      discountedPrice: 799,
      durationMinMinutes: 45,
      durationMaxMinutes: 60,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.78,
      ratingCount: 310,
      images: [{ url: 'https://images.unsplash.com/photo-1519699047748-de8e457a634e?w=400&auto=format&fit=crop&q=80' }],
    },
    {
      name: 'Eyebrow & Upper Lip Precision Threading',
      slug: 'eyebrow-upper-lip-threading',
      categorySlug: 'waxing-threading',
      description: 'Gentle organic antibacterial thread for sharp, elegant arch shaping and hair-free skin.',
      price: 199,
      discountedPrice: 149,
      durationMinMinutes: 15,
      durationMaxMinutes: 20,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.97,
      ratingCount: 450,
      images: [{ url: 'https://images.unsplash.com/photo-1583001931096-959e9a1a6223?w=400&auto=format&fit=crop&q=80' }],
    },
    // Bridal & Party Makeup
    {
      name: 'HD Airbrush Bridal Glam Makeup',
      slug: 'hd-airbrush-bridal-glam-makeup',
      categorySlug: 'bridal-makeup',
      description: '18-hour sweatproof airbrush wedding finish including premium 3D mink lashes and designer saree draping.',
      price: 8999,
      discountedPrice: 7499,
      durationMinMinutes: 120,
      durationMaxMinutes: 180,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.99,
      ratingCount: 65,
      images: [{ url: 'https://images.unsplash.com/photo-1487412720507-e7ab37603c6f?w=400&auto=format&fit=crop&q=80' }],
    },
    {
      name: 'Cocktail Party & Sangeet Makeup',
      slug: 'cocktail-party-sangeet-makeup',
      categorySlug: 'bridal-makeup',
      description: 'Soft glam party makeup with shimmer eye pigments, contouring, and modern soft hair curls.',
      price: 2999,
      discountedPrice: 2499,
      durationMinMinutes: 60,
      durationMaxMinutes: 90,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.90,
      ratingCount: 142,
      images: [{ url: 'https://images.unsplash.com/photo-1512496015851-a90fb38ba796?w=400&auto=format&fit=crop&q=80' }],
    },
    // Nails & Pedicure
    {
      name: 'Crystal Rose Petal Pedicure & Spa',
      slug: 'crystal-rose-petal-pedicure-spa',
      categorySlug: 'nails-pedicure',
      description: 'Warm sea salt scrub, rose petal soak, heel callous buffering, and relaxing aromatic foot massage.',
      price: 1199,
      discountedPrice: 899,
      durationMinMinutes: 45,
      durationMaxMinutes: 60,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.85,
      ratingCount: 175,
      images: [{ url: 'https://images.unsplash.com/photo-1604654894610-df63bc536371?w=400&auto=format&fit=crop&q=80' }],
    },
    {
      name: 'Gel Nail Extensions & Chrome Art',
      slug: 'gel-nail-extensions-chrome-art',
      categorySlug: 'nails-pedicure',
      description: 'Durable salon acrylic/gel extensions with trendy chrome, glitter, or French tips lasting up to 4 weeks.',
      price: 2199,
      discountedPrice: 1799,
      durationMinMinutes: 60,
      durationMaxMinutes: 75,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.88,
      ratingCount: 89,
      images: [{ url: 'https://images.unsplash.com/photo-1519014816548-bf5fe059798b?w=400&auto=format&fit=crop&q=80' }],
    },
    // Massage & Wellness
    {
      name: 'Full Body Swedish Aromatherapy Massage',
      slug: 'full-body-swedish-aromatherapy-massage',
      categorySlug: 'massage-wellness',
      description: 'Relaxing 60-minute Swedish strokes with organic lavender and eucalyptus oils to melt away tension.',
      price: 2499,
      discountedPrice: 1999,
      durationMinMinutes: 60,
      durationMaxMinutes: 75,
      gender: 'female',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.95,
      ratingCount: 112,
      images: [{ url: 'https://images.unsplash.com/photo-1544161515-4ab6ce6db874?w=400&auto=format&fit=crop&q=80' }],
    },
    {
      name: 'Head, Neck & Shoulder Destress Massage',
      slug: 'head-neck-shoulder-destress-massage',
      categorySlug: 'massage-wellness',
      description: 'Quick acupressure therapy using cooling herbal oils targeting desk fatigue and neck tightness.',
      price: 799,
      discountedPrice: 599,
      durationMinMinutes: 30,
      durationMaxMinutes: 40,
      gender: 'unisex',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.89,
      ratingCount: 164,
      images: [{ url: 'https://images.unsplash.com/photo-1519823551278-64ac92734fb1?w=400&auto=format&fit=crop&q=80' }],
    },
    // De-Tan & Bleach
    {
      name: 'Sara Tan-Clear Herbal Face & Neck Pack',
      slug: 'sara-tan-clear-face-neck-pack',
      categorySlug: 'detan-bleach',
      description: 'Infused with eucalyptus and clove extract to remove hyperpigmentation and sun damage instantly.',
      price: 699,
      discountedPrice: 499,
      durationMinMinutes: 30,
      durationMaxMinutes: 40,
      gender: 'unisex',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.82,
      ratingCount: 135,
      images: [{ url: 'https://images.unsplash.com/photo-1512290900672-1f02f43cb8d2?w=400&auto=format&fit=crop&q=80' }],
    },
    // Men's Grooming
    {
      name: 'Charcoal Deep Detox Face Cleanup (Men)',
      slug: 'charcoal-deep-detox-cleanup-men',
      categorySlug: 'mens-grooming',
      description: 'Bamboo charcoal scrub with ozone steam to extract deep sebum, sweat debris, and blackheads.',
      price: 999,
      discountedPrice: 799,
      durationMinMinutes: 40,
      durationMaxMinutes: 50,
      gender: 'male',
      status: 'APPROVED',
      isActive: true,
      ratingAvg: 4.84,
      ratingCount: 78,
      images: [{ url: 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?w=400&auto=format&fit=crop&q=80' }],
    },
  ];

  const serviceMap = new Map();
  for (const srv of serviceDefs) {
    const categoryId = categoryMap.get(srv.categorySlug);
    if (!categoryId) continue;

    const payload = {
      name: srv.name,
      slug: srv.slug,
      categoryId,
      description: srv.description,
      price: srv.price,
      discountedPrice: srv.discountedPrice,
      durationMinMinutes: srv.durationMinMinutes,
      durationMaxMinutes: srv.durationMaxMinutes,
      gender: srv.gender,
      status: srv.status,
      isActive: srv.isActive,
      ratingAvg: srv.ratingAvg,
      ratingCount: srv.ratingCount,
      images: srv.images,
      updatedAt: new Date(),
    };

    const existing = await db.collection('services').findOneAndUpdate(
      { slug: srv.slug },
      { $set: payload, $setOnInsert: { createdAt: new Date() } },
      { upsert: true, returnDocument: 'after' }
    );
    const id = existing?._id || existing?.value?._id;
    serviceMap.set(srv.slug, { id, ...payload });
  }
  console.log(`Services ready: ${serviceMap.size}`);

  // =========================================================================
  // 10. SEED PACKAGES & COMBOS (6 PACKAGES)
  // =========================================================================
  console.log('10. Seeding Packages & Combos...');
  const srvFacial = serviceMap.get('diamond-glow-radiance-facial');
  const srvHair = serviceMap.get('moroccan-argan-oil-hair-spa');
  const srvWax = serviceMap.get('rica-white-chocolate-waxing-full-body');
  const srvPedi = serviceMap.get('crystal-rose-petal-pedicure-spa');
  const srvMassage = serviceMap.get('full-body-swedish-aromatherapy-massage');
  const srvPartyMakeup = serviceMap.get('cocktail-party-sangeet-makeup');

  const packageDefs = [
    {
      name: 'Royal Bridal Glow & Pre-Wedding Ritual',
      slug: 'royal-bridal-glow-pre-wedding-ritual',
      categoryId: categoryMap.get('bridal-makeup'),
      description: 'Complete 3-step luxury pre-bridal package including diamond facial, Moroccan hair spa, and full body waxing.',
      price: 4999,
      originalPrice: 7500,
      discountedPrice: 4799,
      durationMinMinutes: 150,
      durationMaxMinutes: 180,
      thumbnail: { url: 'https://images.unsplash.com/photo-1487412720507-e7ab37603c6f?w=400&auto=format&fit=crop&q=80' },
      badges: ['BESTSELLER', 'BRIDAL_SPECIAL', 'SAVE_35%'],
      status: 'APPROVED',
      isActive: true,
      items: [
        { serviceId: srvFacial.id, name: srvFacial.name, isMandatory: true, isDefaultSelected: true, extraCharge: 0, durationMinMinutes: 60 },
        { serviceId: srvHair.id, name: srvHair.name, isMandatory: true, isDefaultSelected: true, extraCharge: 0, durationMinMinutes: 45 },
        { serviceId: srvWax.id, name: srvWax.name, isMandatory: false, isDefaultSelected: true, extraCharge: 0, durationMinMinutes: 45 },
      ],
    },
    {
      name: 'Weekend Urban Refresh & Head-to-Toe Spa',
      slug: 'weekend-urban-refresh-head-to-toe-spa',
      categoryId: categoryMap.get('massage-wellness'),
      description: 'Stress-busting relaxation package with Swedish aromatherapy massage, foot spa pedicure, and hydra cleanse.',
      price: 3499,
      originalPrice: 5200,
      discountedPrice: 3299,
      durationMinMinutes: 120,
      durationMaxMinutes: 150,
      thumbnail: { url: 'https://images.unsplash.com/photo-1544161515-4ab6ce6db874?w=400&auto=format&fit=crop&q=80' },
      badges: ['POPULAR', 'WEEKEND_DEAL'],
      status: 'APPROVED',
      isActive: true,
      items: [
        { serviceId: srvMassage.id, name: srvMassage.name, isMandatory: true, isDefaultSelected: true, extraCharge: 0, durationMinMinutes: 60 },
        { serviceId: srvPedi.id, name: srvPedi.name, isMandatory: true, isDefaultSelected: true, extraCharge: 0, durationMinMinutes: 45 },
      ],
    },
    {
      name: 'Glow Queen Pre-Party Glam Combo',
      slug: 'glow-queen-pre-party-glam-combo',
      categoryId: categoryMap.get('bridal-makeup'),
      description: 'Glamorous cocktail party makeup bundled with blowout hair styling and express nail chrome polish.',
      price: 3999,
      originalPrice: 5800,
      discountedPrice: 3699,
      durationMinMinutes: 90,
      durationMaxMinutes: 120,
      thumbnail: { url: 'https://images.unsplash.com/photo-1512496015851-a90fb38ba796?w=400&auto=format&fit=crop&q=80' },
      badges: ['PARTY_LOOK', 'SAVE_25%'],
      status: 'APPROVED',
      isActive: true,
      items: [
        { serviceId: srvPartyMakeup.id, name: srvPartyMakeup.name, isMandatory: true, isDefaultSelected: true, extraCharge: 0, durationMinMinutes: 60 },
        { serviceId: srvHair.id, name: srvHair.name, isMandatory: true, isDefaultSelected: true, extraCharge: 0, durationMinMinutes: 30 },
      ],
    },
    {
      name: 'Hydra Monsoon Glow Express',
      slug: 'hydra-monsoon-glow-express',
      categoryId: categoryMap.get('facial-skincare'),
      description: 'Quick anti-humidity hydration facial with crystal foot reflexology.',
      price: 1999,
      originalPrice: 2800,
      discountedPrice: 1799,
      durationMinMinutes: 75,
      durationMaxMinutes: 90,
      thumbnail: { url: 'https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=400&auto=format&fit=crop&q=80' },
      badges: ['SAVE_30%'],
      status: 'APPROVED',
      isActive: true,
      items: [
        { serviceId: srvFacial.id, name: srvFacial.name, isMandatory: true, isDefaultSelected: true, extraCharge: 0, durationMinMinutes: 45 },
        { serviceId: srvPedi.id, name: srvPedi.name, isMandatory: false, isDefaultSelected: true, extraCharge: 0, durationMinMinutes: 30 },
      ],
    },
  ];

  const packageMap = new Map();
  for (const pkg of packageDefs) {
    const existing = await db.collection('packages').findOneAndUpdate(
      { slug: pkg.slug },
      { $set: { ...pkg, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true, returnDocument: 'after' }
    );
    packageMap.set(pkg.slug, existing?._id || existing?.value?._id);
  }
  console.log(`Packages seeded: ${packageMap.size}`);

  // =========================================================================
  // 11. SEED COUPONS & PROMOS (6 ACTIVE COUPONS)
  // =========================================================================
  console.log('11. Seeding Coupons...');
  const couponDefs = [
    {
      code: 'FIRST50',
      name: 'Welcome 50% Discount',
      description: 'Get 50% OFF on your very first doorstep salon booking with GetReady',
      discountType: 'PERCENTAGE',
      discountValue: 50,
      minOrderValue: 499,
      maxDiscountAmount: 250,
      usageLimit: 10000,
      usedCount: 342,
      perUserLimit: 1,
      status: 'ACTIVE',
      isActive: true,
    },
    {
      code: 'GLOW20',
      name: 'Glow Club 20% OFF',
      description: '20% discount on all facials and skincare therapies',
      discountType: 'PERCENTAGE',
      discountValue: 20,
      minOrderValue: 999,
      maxDiscountAmount: 500,
      usageLimit: 5000,
      usedCount: 819,
      perUserLimit: 3,
      status: 'ACTIVE',
      isActive: true,
    },
    {
      code: 'WEDDING500',
      name: 'Bridal Grand ₹500 OFF',
      description: 'Flat ₹500 OFF on all bridal makeup and pre-wedding packages',
      discountType: 'FLAT',
      discountValue: 500,
      minOrderValue: 2500,
      maxDiscountAmount: 500,
      usageLimit: 2000,
      usedCount: 145,
      perUserLimit: 2,
      status: 'ACTIVE',
      isActive: true,
    },
    {
      code: 'FLAT100',
      name: 'Quick ₹100 Off',
      description: 'Flat ₹100 off on any service order above ₹499',
      discountType: 'FLAT',
      discountValue: 100,
      minOrderValue: 499,
      maxDiscountAmount: 100,
      usageLimit: 5000,
      usedCount: 1205,
      perUserLimit: 5,
      status: 'ACTIVE',
      isActive: true,
    },
    {
      code: 'FESTIVE15',
      name: 'Festive Season 15% OFF',
      description: 'Celebrate festive days with 15% discount across all hair and beauty services',
      discountType: 'PERCENTAGE',
      discountValue: 15,
      minOrderValue: 799,
      maxDiscountAmount: 300,
      usageLimit: 3000,
      usedCount: 420,
      perUserLimit: 2,
      status: 'ACTIVE',
      isActive: true,
    },
    {
      code: 'VIPCLUB',
      name: 'VIP Member Exclusive ₹200',
      description: 'Extra ₹200 flat savings exclusively for registered Glow Club members',
      discountType: 'FLAT',
      discountValue: 200,
      minOrderValue: 1200,
      maxDiscountAmount: 200,
      usageLimit: 5000,
      usedCount: 260,
      perUserLimit: 4,
      status: 'ACTIVE',
      isActive: true,
    },
  ];

  for (const c of couponDefs) {
    await db.collection('coupons').findOneAndUpdate(
      { code: c.code },
      {
        $set: {
          ...c,
          validFrom: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
          validTo: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
          deletedAt: null,
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );
  }
  console.log(`Coupons seeded: ${couponDefs.length}`);

  // =========================================================================
  // 12. SEED MEMBERSHIP PLANS (3 TIERS)
  // =========================================================================
  console.log('12. Seeding Membership Plans...');
  const membershipPlanDefs = [
    {
      planCode: 'GLOW_MONTHLY',
      name: 'Glow Club Monthly Pass',
      description: '15% discount on every booking, 1 free eyebrow threading/cleanup per month, plus 500 Welcome Points.',
      displayOrder: 1,
      price: 299,
      billingCycle: 'MONTHLY',
      durationDays: 30,
      discountType: 'PERCENTAGE',
      discountValue: 15,
      maxDiscountPerBooking: 300,
      minBookingSubtotal: 499,
      loyaltyMultiplier: 1.5,
      welcomeBonusPoints: 500,
      freeHygieneKit: false,
      priorityBooking: false,
      instantServiceAccess: true,
      status: 'ACTIVE',
      isActive: true,
      perks: [
        '15% flat savings on all salon services',
        '1 complimentary eyebrow shaping/cleanup',
        '500 welcome reward points',
        'Instant priority booking slot unlock',
      ],
      marketingConfig: {
        badgeText: 'MOST POPULAR',
        heroTitle: 'Glow Club Monthly Pass',
        heroSubtitle: 'Save on every beauty visit with instant cash discounts and bonus points.',
        accentColor: '#F59E0B',
      },
    },
    {
      planCode: 'GLOW_QUARTERLY',
      name: 'Glow Club 90-Day VIP',
      description: '20% off on all services, 2 complimentary cleanups/hair spa, 1,200 points, and priority beauticians.',
      displayOrder: 2,
      price: 699,
      billingCycle: 'QUARTERLY',
      durationDays: 90,
      discountType: 'PERCENTAGE',
      discountValue: 20,
      maxDiscountPerBooking: 600,
      minBookingSubtotal: 499,
      loyaltyMultiplier: 2.0,
      welcomeBonusPoints: 1200,
      freeHygieneKit: true,
      priorityBooking: true,
      instantServiceAccess: true,
      status: 'ACTIVE',
      isActive: true,
      perks: [
        '20% savings on all salon services',
        '2 complimentary hair spa/hydra cleanses',
        '1,200 welcome reward points (worth ₹120)',
        'Free safety & hygiene kit with every visit',
        'Top-rated 5★ Beautician guarantee',
      ],
      marketingConfig: {
        badgeText: 'BEST VALUE',
        heroTitle: 'Glow Club 90-Day VIP',
        heroSubtitle: 'Our best value membership with free hygiene kits on every single booking.',
        accentColor: '#10B981',
      },
    },
    {
      planCode: 'VIP_ANNUAL',
      name: 'Platinum Luxury Club (Annual)',
      description: '25% off all year round, 4 complimentary luxury services, 3,000 bonus points, and dedicated concierge.',
      displayOrder: 3,
      price: 1999,
      billingCycle: 'ANNUAL',
      durationDays: 365,
      discountType: 'PERCENTAGE',
      discountValue: 25,
      maxDiscountPerBooking: 1000,
      minBookingSubtotal: 0,
      loyaltyMultiplier: 3.0,
      welcomeBonusPoints: 3000,
      freeHygieneKit: true,
      priorityBooking: true,
      instantServiceAccess: true,
      status: 'ACTIVE',
      isActive: true,
      perks: [
        '25% flat savings on all services for 365 days',
        '4 complimentary luxury services included',
        '3,000 welcome reward points',
        'Dedicated VIP customer concierge',
        'Zero cancellation fees anytime',
      ],
      marketingConfig: {
        badgeText: 'ELITE VIP',
        heroTitle: 'Platinum Luxury Club',
        heroSubtitle: 'The ultimate luxury beauty club for unmatched year-round pampering.',
        accentColor: '#8B5CF6',
      },
    },
  ];

  const planMap = new Map();
  for (const plan of membershipPlanDefs) {
    const existing = await db.collection('membershipplans').findOneAndUpdate(
      { planCode: plan.planCode },
      { $set: { ...plan, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true, returnDocument: 'after' }
    );
    planMap.set(plan.planCode, existing?._id || existing?.value?._id);
  }
  console.log(`Membership plans ready: ${planMap.size}`);

  // =========================================================================
  // 13. SEED BEAUTICIANS (10 BEAUTICIANS)
  // =========================================================================
  console.log('13. Seeding Beauticians & Profiles...');
  const beauticianProfiles = [
    {
      name: 'Sunita Rao',
      phone: '9876511221',
      email: 'sunita.rao@getready.com',
      operationalStatus: 'AVAILABLE',
      kycStatus: 'VERIFIED',
      rating: 4.95,
      completed: 154,
      experienceYears: 6,
      skills: ['Bridal Makeup', 'Diamond Glow Facial', 'Swedish Massage', 'Rica Waxing'],
      bank: { bankName: 'HDFC Bank', accountNumber: '9876543218821', ifscCode: 'HDFC0001234', upiId: 'sunita@okhdfcbank' },
    },
    {
      name: 'Pooja Gupta',
      phone: '9876511222',
      email: 'pooja.gupta@getready.com',
      operationalStatus: 'BUSY',
      kycStatus: 'VERIFIED',
      rating: 4.88,
      completed: 118,
      experienceYears: 4,
      skills: ['Hydra Facial', 'Hair Spa', 'Rica Waxing', 'Crystal Pedicure'],
      bank: { bankName: 'State Bank of India', accountNumber: '334455664392', ifscCode: 'SBIN0004321', upiId: 'pooja@oksbi' },
    },
    {
      name: 'Kavita Nair',
      phone: '9876511223',
      email: 'kavita.nair@getready.com',
      operationalStatus: 'ONLINE',
      kycStatus: 'VERIFIED',
      rating: 4.92,
      completed: 95,
      experienceYears: 5,
      skills: ['Keratin Treatment', 'Party Makeup', 'O3+ Facial'],
      bank: { bankName: 'ICICI Bank', accountNumber: '112233441104', ifscCode: 'ICIC0001104', upiId: 'kavita@okicici' },
    },
    {
      name: 'Meera Joshi',
      phone: '9876511224',
      email: 'meera.joshi@getready.com',
      operationalStatus: 'OFFLINE',
      kycStatus: 'VERIFIED',
      rating: 4.80,
      completed: 76,
      experienceYears: 3,
      skills: ['Facials', 'Nail Extensions', 'Swedish Massage'],
      bank: { bankName: 'Axis Bank', accountNumber: '918273645521', ifscCode: 'UTIB0000552', upiId: 'meera@okaxis' },
    },
    {
      name: 'Priya Das',
      phone: '9876511225',
      email: 'priya.das@getready.com',
      operationalStatus: 'AVAILABLE',
      kycStatus: 'VERIFIED',
      rating: 4.85,
      completed: 62,
      experienceYears: 3,
      skills: ['Aromatherapy Massage', 'Waxing', 'Sara Tan Clear'],
      bank: { bankName: 'HDFC Bank', accountNumber: '5010043291827', ifscCode: 'HDFC0001234', upiId: 'priya@okhdfc' },
    },
    {
      name: 'Ananya Verma',
      phone: '9876511226',
      email: 'ananya.verma@getready.com',
      operationalStatus: 'BUSY',
      kycStatus: 'VERIFIED',
      rating: 4.91,
      completed: 140,
      experienceYears: 7,
      skills: ['Airbrush Makeup', 'Hair Spa', 'Pre-Bridal Rituals'],
      bank: { bankName: 'Kotak Mahindra Bank', accountNumber: '781920394817', ifscCode: 'KKBK0000213', upiId: 'ananya@kotak' },
    },
    {
      name: 'Shalini Saxena',
      phone: '9876511227',
      email: 'shalini.saxena@getready.com',
      operationalStatus: 'OFFLINE',
      kycStatus: 'PENDING', // Ready for Admin KYC Approval workflow testing
      rating: 4.70,
      completed: 12,
      experienceYears: 2,
      skills: ['Basic Facials', 'Threading', 'Hair Spa'],
      bank: { bankName: 'Punjab National Bank', accountNumber: '2415001198273', ifscCode: 'PUNB0024150', upiId: 'shalini@pnb' },
    },
    {
      name: 'Rekha Choudhary',
      phone: '9876511228',
      email: 'rekha.c@getready.com',
      operationalStatus: 'OFFLINE',
      kycStatus: 'UNDER_REVIEW', // Ready for Admin KYC review
      rating: 4.65,
      completed: 5,
      experienceYears: 1,
      skills: ['Waxing', 'Pedicure'],
      bank: { bankName: 'State Bank of India', accountNumber: '445566778899', ifscCode: 'SBIN0004321', upiId: 'rekha@oksbi' },
    },
    {
      name: 'Neelam Tiwari',
      phone: '9876511229',
      email: 'neelam.tiwari@getready.com',
      operationalStatus: 'AVAILABLE',
      kycStatus: 'VERIFIED',
      rating: 4.94,
      completed: 168,
      experienceYears: 8,
      skills: ['Bridal Makeover', 'Facial Glow', 'Full Body Waxing'],
      bank: { bankName: 'Bank of Baroda', accountNumber: '381920394857', ifscCode: 'BARB0BHOPAL', upiId: 'neelam@bob' },
    },
    {
      name: 'Tanya Sen',
      phone: '9876511230',
      email: 'tanya.sen@getready.com',
      operationalStatus: 'ONLINE',
      kycStatus: 'VERIFIED',
      rating: 4.86,
      completed: 83,
      experienceYears: 4,
      skills: ['Gel Polish', 'Swedish Massage', 'Eye & Brow Care'],
      bank: { bankName: 'HDFC Bank', accountNumber: '5010098765432', ifscCode: 'HDFC0001234', upiId: 'tanya@okhdfc' },
    },
  ];

  const seededBeauticians = [];

  for (let idx = 0; idx < beauticianProfiles.length; idx += 1) {
    const b = beauticianProfiles[idx];
    const userRes = await db.collection('users').findOneAndUpdate(
      { email: b.email },
      {
        $set: {
          name: b.name,
          phone: b.phone,
          email: b.email,
          role: 'beautician',
          password: customerPassword,
          isActive: true,
          status: 'ACTIVE',
          deletedAt: null,
          emailVerifiedAt: new Date(),
          phoneVerifiedAt: new Date(),
          updatedAt: new Date(),
        },
        $setOnInsert: {
          createdAt: new Date(),
          referralCode: `BEA${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    const userId = (userRes?._id || userRes?.value?._id).toString();
    const loc = getRandomLocation(5);

    const profileRes = await db.collection('beauticianprofiles').findOneAndUpdate(
      { userId },
      {
        $set: {
          userId,
          bio: `Certified professional beautician with ${b.experienceYears} years of expertise in doorstep luxury salon services. Dedicated to 100% sterile tools, hygiene, and exceptional glow outcomes.`,
          experienceYears: b.experienceYears,
          operationalStatus: b.operationalStatus,
          isAvailable: b.operationalStatus === 'AVAILABLE' || b.operationalStatus === 'ONLINE',
          kycStatus: b.kycStatus,
          status: b.kycStatus === 'VERIFIED' ? 'APPROVED' : 'PENDING',
          ratingAvg: b.rating,
          ratingCount: b.completed,
          completedBookingsCount: b.completed,
          monthlyEarnings: Math.round(b.completed * 320),
          skills: b.skills,
          serviceRadiusKm: 15,
          address: {
            line1: 'Arera Colony & MP Nagar Commercial Belt',
            city: 'Bhopal',
            state: 'Madhya Pradesh',
            pincode: '462016',
            country: 'India',
            location: { type: 'Point', coordinates: loc },
          },
          profilePhoto: {
            url: `https://images.unsplash.com/photo-${1573496359142 + idx}?w=300&auto=format&fit=crop&q=80`,
          },
          documents: [
            {
              docType: 'aadhaar_front',
              docNumber: '5421-9988-1234',
              status: b.kycStatus === 'VERIFIED' ? 'VERIFIED' : 'PENDING',
              file: { url: 'https://images.unsplash.com/photo-1589829545856-d10d557cf95f?w=600' },
              uploadedAt: new Date(),
            },
            {
              docType: 'license',
              docNumber: `LKN-BEAUTY-2024-${100 + idx}`,
              status: b.kycStatus === 'VERIFIED' ? 'VERIFIED' : 'PENDING',
              file: { url: 'https://images.unsplash.com/photo-1589829545856-d10d557cf95f?w=600' },
              uploadedAt: new Date(),
            },
          ],
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true, returnDocument: 'after' }
    );
    const profileId = profileRes?._id || profileRes?.value?._id;
    seededBeauticians.push({ userId, profileId, ...b });

    // Bank Detail
    if (b.bank) {
      await db.collection('bankdetails').findOneAndUpdate(
        { userId },
        {
          $set: {
            userId,
            beauticianProfileId: profileId,
            accountHolderName: b.name,
            accountNumber: b.bank.accountNumber,
            ifscCode: b.bank.ifscCode,
            bankName: b.bank.bankName,
            branchName: 'Main Branch, Bhopal',
            upiId: b.bank.upiId,
            status: 'VERIFIED',
            verifiedAt: new Date(),
            verifiedBy: 'SYSTEM',
            deletedAt: null,
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true }
      );
    }

    // Work History & Certificates
    await db.collection('workhistories').findOneAndUpdate(
      { beauticianProfileId: profileId, companyName: 'Kaya Skin Clinic & Salon' },
      {
        $set: {
          beauticianProfileId: profileId,
          companyName: 'Kaya Skin Clinic & Salon',
          role: 'Senior Aesthetician & Skin Specialist',
          startDate: new Date('2021-01-15'),
          endDate: new Date('2024-03-31'),
          isCurrent: false,
          description: 'Provided advanced hydra facials, diamond peels, and holistic wellness therapies.',
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );

    await db.collection('certificates').findOneAndUpdate(
      { beauticianProfileId: profileId, title: 'CIDESCO International Esthetics Diploma' },
      {
        $set: {
          beauticianProfileId: profileId,
          title: 'CIDESCO International Esthetics Diploma',
          issuingOrganization: 'CIDESCO World Beauty Federation',
          issueDate: new Date('2020-06-10'),
          status: 'VERIFIED',
          certificateImage: { url: 'https://images.unsplash.com/photo-1589829545856-d10d557cf95f?w=600' },
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );
  }
  console.log(`Beauticians ready: ${seededBeauticians.length}`);

  // =========================================================================
  // 14. SEED CUSTOMERS (8 CUSTOMERS)
  // =========================================================================
  console.log('14. Seeding Customers...');
  const customersData = [
    { name: 'Riya Sharma', phone: '9876500001', email: 'riya.sharma@gmail.com', totalSpent: 42500, bookingsCount: 14, plan: 'VIP_ANNUAL' },
    { name: 'Pooja Agarwal', phone: '9930128910', email: 'pooja.a@gmail.com', totalSpent: 38400, bookingsCount: 12, plan: 'GLOW_QUARTERLY' },
    { name: 'Sunita Kapoor', phone: '9820048192', email: 'sunita.k@gmail.com', totalSpent: 26800, bookingsCount: 9, plan: 'GLOW_MONTHLY' },
    { name: 'Sneha Deshmukh', phone: '9845012891', email: 'sneha.d@gmail.com', totalSpent: 19500, bookingsCount: 7, plan: null },
    { name: 'Ritu Sen', phone: '9833456789', email: 'ritu.sen@gmail.com', totalSpent: 14200, bookingsCount: 5, plan: null },
    { name: 'Deepika Patel', phone: '9844567890', email: 'deepika.p@gmail.com', totalSpent: 11800, bookingsCount: 4, plan: null },
    { name: 'Kavita Sundaram', phone: '9871120983', email: 'kavita.s@gmail.com', totalSpent: 29400, bookingsCount: 10, plan: 'GLOW_MONTHLY' },
    { name: 'Anjali Mehta', phone: '9833112233', email: 'anjali.m@gmail.com', totalSpent: 4500, bookingsCount: 2, plan: null },
  ];

  const seededCustomers = [];
  for (const c of customersData) {
    const userRes = await db.collection('users').findOneAndUpdate(
      { email: c.email },
      {
        $set: {
          name: c.name,
          phone: c.phone,
          email: c.email,
          role: 'customer',
          password: customerPassword,
          isActive: true,
          status: 'ACTIVE',
          deletedAt: null,
          emailVerifiedAt: new Date(),
          phoneVerifiedAt: new Date(),
          totalSpent: c.totalSpent,
          bookingsCount: c.bookingsCount,
          updatedAt: new Date(),
        },
        $setOnInsert: {
          createdAt: new Date(),
          referralCode: `CUST${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    const userIdObj = userRes?._id || userRes?.value?._id;
    const userId = userIdObj.toString();
    seededCustomers.push({ userId, userIdObj, ...c });

    // Seed Saved Addresses (Home & Work)
    await db.collection('addresses').findOneAndUpdate(
      { userId: userIdObj, label: 'HOME' },
      {
        $set: {
          userId: userIdObj,
          label: 'HOME',
          addressLine1: `Villa ${12 + seededCustomers.length}, Signature Enclave, Arera Colony`,
          addressLine2: 'Near 10 No. Market & Metro Pillar 42',
          landmark: 'Opposite Arera Club',
          city: 'Bhopal',
          state: 'Madhya Pradesh',
          pincode: '462016',
          location: { type: 'Point', coordinates: [77.4126 + 0.005, 23.2599 + 0.003] },
          isDefault: true,
          isActive: true,
          deletedAt: null,
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );

    await db.collection('addresses').findOneAndUpdate(
      { userId: userIdObj, label: 'WORK' },
      {
        $set: {
          userId: userIdObj,
          label: 'WORK',
          addressLine1: 'Corporate Tower 4, Zone-I, MP Nagar',
          addressLine2: '6th Floor, WorkTech Office Park',
          landmark: 'Beside DB City Mall',
          city: 'Bhopal',
          state: 'Madhya Pradesh',
          pincode: '462011',
          location: { type: 'Point', coordinates: [77.4126 - 0.004, 23.2599 + 0.007] },
          isDefault: false,
          isActive: true,
          deletedAt: null,
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );

    // Seed Customer Family Members / Profiles
    await db.collection('members').findOneAndUpdate(
      { userId: userIdObj, relationship: 'Self' },
      {
        $set: {
          userId: userIdObj,
          accountOwnerId: userId,
          name: c.name,
          relationship: 'Self',
          phone: c.phone,
          gender: 'FEMALE',
          age: 28,
          skinType: 'Normal to Dry',
          hairType: 'Wavy & Silky',
          allergies: ['None'],
          status: 'ACTIVE',
          isActive: true,
          deletedAt: null,
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );

    if (c.name === 'Riya Sharma') {
      await db.collection('members').findOneAndUpdate(
        { userId: userIdObj, name: 'Sunita Sharma' },
        {
          $set: {
            userId: userIdObj,
            accountOwnerId: userId,
            name: 'Sunita Sharma',
            relationship: 'Mother',
            phone: '9876500002',
            gender: 'FEMALE',
            age: 54,
            skinType: 'Mature Sensitive',
            hairType: 'Straight',
            allergies: ['Ammonia'],
            status: 'ACTIVE',
            isActive: true,
            deletedAt: null,
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true }
      );

      await db.collection('members').findOneAndUpdate(
        { userId: userIdObj, name: 'Ananya Sharma' },
        {
          $set: {
            userId: userIdObj,
            accountOwnerId: userId,
            name: 'Ananya Sharma',
            relationship: 'Sister',
            phone: '9876500003',
            gender: 'FEMALE',
            age: 24,
            skinType: 'Oily & Acne Prone',
            hairType: 'Curly',
            allergies: ['Strong Fragrance'],
            status: 'ACTIVE',
            isActive: true,
            deletedAt: null,
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true }
      );
    }

    // Seed Active Membership for subscriber customers
    if (c.plan && planMap.has(c.plan)) {
      const planId = planMap.get(c.plan);
      const planDoc = membershipPlanDefs.find((p) => p.planCode === c.plan);
      await db.collection('usermemberships').findOneAndUpdate(
        { userId },
        {
          $set: {
            subscriptionId: `SUB-${c.plan}-${userId.slice(-6).toUpperCase()}`,
            userId,
            planId,
            planCode: c.plan,
            planSnapshot: planDoc,
            status: 'ACTIVE',
            startDate: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000),
            endDate: new Date(Date.now() + (planDoc.durationDays - 15) * 24 * 60 * 60 * 1000),
            autoRenew: true,
            paymentOrderId: `order_${crypto.randomBytes(6).toString('hex')}`,
            paymentId: `pay_${crypto.randomBytes(6).toString('hex')}`,
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true }
      );
    }
  }
  console.log(`Customers ready: ${seededCustomers.length}`);

  // =========================================================================
  // 15. SEED WALLETS & TRANSACTIONS
  // =========================================================================
  console.log('15. Seeding Wallets & Transactions...');
  // Primary Customer Wallet: Riya Sharma
  const riya = seededCustomers.find((c) => c.name === 'Riya Sharma');
  if (riya) {
    const riyaWallet = await db.collection('wallets').findOneAndUpdate(
      { userId: riya.userId },
      {
        $set: {
          userId: riya.userId,
          walletType: 'CUSTOMER',
          balance: 3500,
          pendingWithdrawalBalance: 0,
          points: 1250,
          cashbackBalance: 450,
          totalCashbackEarned: 1200,
          totalPointsEarned: 3500,
          walletNumber: `WLT-CUST-${riya.userId.slice(-6).toUpperCase()}`,
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true, returnDocument: 'after' }
    );
    const riyaWalletId = riyaWallet?._id || riyaWallet?.value?._id;

    // Customer transactions
    const custTxns = [
      {
        title: 'Wallet Top-up via Razorpay UPI',
        type: 'CREDIT',
        category: 'TOPUP',
        amount: 2000,
        balanceAfter: 2000,
        description: 'Instant UPI topup from Google Pay',
        daysAgo: 14,
      },
      {
        title: 'Payment for Booking #BK-20261014-1002',
        type: 'DEBIT',
        category: 'BOOKING_PAYMENT',
        amount: 1599,
        balanceAfter: 401,
        description: 'Payment for Diamond Facial service',
        daysAgo: 14,
      },
      {
        title: 'Instant Cashback Credited',
        type: 'CREDIT',
        category: 'CASHBACK',
        amount: 200,
        balanceAfter: 601,
        description: 'Promo cashback on wedding season booking',
        daysAgo: 10,
      },
      {
        title: 'Glow Club Loyalty Bonus Added',
        type: 'CREDIT',
        category: 'LOYALTY_POINTS_EARNED',
        amount: 0,
        points: 500,
        balanceAfter: 601,
        description: 'Welcome reward points for joining VIP Club',
        daysAgo: 8,
      },
      {
        title: 'Wallet Reload',
        type: 'CREDIT',
        category: 'TOPUP',
        amount: 3000,
        balanceAfter: 3601,
        description: 'Fast checkout balance recharge',
        daysAgo: 3,
      },
    ];

    for (const tx of custTxns) {
      await db.collection('wallettransactions').findOneAndUpdate(
        { userId: riya.userId, title: tx.title },
        {
          $set: {
            walletId: riyaWalletId,
            userId: riya.userId,
            title: tx.title,
            type: tx.type,
            category: tx.category,
            amount: tx.amount,
            points: tx.points || 0,
            balanceAfter: tx.balanceAfter,
            pointsBalanceAfter: 1250,
            status: 'COMPLETED',
            referenceId: `REF_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
            description: tx.description,
            createdAt: new Date(Date.now() - tx.daysAgo * 24 * 60 * 60 * 1000),
            updatedAt: new Date(),
          },
          $setOnInsert: {},
        },
        { upsert: true }
      );
    }
  }

  // Primary Beautician Wallet: Sunita Rao (Exact Available Balance: 12,450.80 matching app screen)
  const sunita = seededBeauticians.find((b) => b.name === 'Sunita Rao');
  if (sunita) {
    const sunitaWallet = await db.collection('wallets').findOneAndUpdate(
      { userId: sunita.userId },
      {
        $set: {
          userId: sunita.userId,
          walletType: 'BEAUTICIAN',
          balance: 12450.8,
          pendingWithdrawalBalance: 4500,
          totalEarnedLifetime: 142800,
          totalWithdrawnLifetime: 85000,
          currentMonthEarnings: 38500,
          points: 0,
          walletNumber: `WLT-BEA-${sunita.userId.slice(-6).toUpperCase()}`,
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true, returnDocument: 'after' }
    );
    const sunitaWalletId = sunitaWallet?._id || sunitaWallet?.value?._id;

    // Beautician transactions
    const beaTxns = [
      {
        title: 'Payout Disbursed to HDFC Bank (•••• 8821)',
        type: 'DEBIT',
        category: 'WITHDRAWAL',
        amount: 8000,
        balanceAfter: 9450.8,
        description: 'Weekly earnings payout successfully credited to HDFC Bank account ending in 8821.',
        daysAgo: 7,
      },
      {
        title: 'Service Earning: HD Bridal Makeup',
        type: 'CREDIT',
        category: 'SERVICE_EARNING',
        amount: 6749,
        balanceAfter: 16199.8,
        description: '90% revenue share for completing Airbrush Bridal Glam Makeup #BK-20261021-1004',
        daysAgo: 6,
      },
      {
        title: 'Platform Convenience Commission (10%)',
        type: 'DEBIT',
        category: 'COMMISSION_DEDUCTION',
        amount: 749,
        balanceAfter: 15450.8,
        description: 'Platform service commission deduction',
        daysAgo: 6,
      },
      {
        title: 'Customer Appreciation Tip',
        type: 'CREDIT',
        category: 'TIP',
        amount: 300,
        balanceAfter: 15750.8,
        description: 'Direct cash tip given by Riya Sharma for exceptional styling',
        daysAgo: 6,
      },
      {
        title: 'Service Earning: Swedish Aromatherapy',
        type: 'CREDIT',
        category: 'SERVICE_EARNING',
        amount: 1799,
        balanceAfter: 17549.8,
        description: 'Booking #BK-20261025-1008 completed',
        daysAgo: 3,
      },
      {
        title: 'Withdrawal Request Initiated (In Review)',
        type: 'DEBIT',
        category: 'WITHDRAWAL',
        amount: 4500,
        balanceAfter: 12450.8,
        description: 'Payout request #WT-8941-XM22 placed to HDFC Bank',
        daysAgo: 1,
      },
    ];

    for (const tx of beaTxns) {
      await db.collection('wallettransactions').findOneAndUpdate(
        { userId: sunita.userId, title: tx.title },
        {
          $set: {
            walletId: sunitaWalletId,
            userId: sunita.userId,
            title: tx.title,
            type: tx.type,
            category: tx.category,
            amount: tx.amount,
            points: 0,
            balanceAfter: tx.balanceAfter,
            pointsBalanceAfter: 0,
            status: 'COMPLETED',
            referenceId: `TXN_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
            bankName: 'HDFC Bank',
            accountNumber: '•••• 8821',
            upiId: 'sunita@okhdfcbank',
            description: tx.description,
            createdAt: new Date(Date.now() - tx.daysAgo * 24 * 60 * 60 * 1000),
            updatedAt: new Date(),
          },
          $setOnInsert: {},
        },
        { upsert: true }
      );
    }
  }

  // =========================================================================
  // 16. SEED BEAUTICIAN PAYOUT REQUESTS (READY FOR ADMIN REVIEW/APPROVAL)
  // =========================================================================
  console.log('16. Seeding Beautician Payout Requests...');
  if (sunita) {
    const payoutRequests = [
      {
        payoutNumber: 'WT-8941-XM22',
        beauticianId: sunita.userId,
        amount: 4500,
        currency: 'INR',
        destination: {
          payoutType: 'BANK_ACCOUNT',
          bankName: 'HDFC Bank',
          accountNumberMasked: '•••• 8821',
          ifscCode: 'HDFC0001234',
          accountHolderName: 'Sunita Rao',
          upiId: 'sunita@okhdfcbank',
        },
        status: 'REQUESTED', // Waiting for Admin to Approve/Reject!
        statusHistory: [
          { status: 'REQUESTED', timestamp: new Date(Date.now() - 12 * 60 * 60 * 1000), actor: 'BEAUTICIAN', notes: 'Weekly earnings transfer' },
        ],
      },
      {
        payoutNumber: 'WT-7821-XM19',
        beauticianId: sunita.userId,
        amount: 6000,
        currency: 'INR',
        destination: {
          payoutType: 'UPI',
          upiId: 'sunita@okhdfcbank',
          accountHolderName: 'Sunita Rao',
        },
        status: 'PROCESSING',
        statusHistory: [
          { status: 'REQUESTED', timestamp: new Date(Date.now() - 36 * 60 * 60 * 1000), actor: 'BEAUTICIAN' },
          { status: 'PROCESSING', timestamp: new Date(Date.now() - 24 * 60 * 60 * 1000), actor: 'ADMIN', notes: 'Batch sent to RazorpayX' },
        ],
      },
      {
        payoutNumber: 'WT-6412-XM11',
        beauticianId: sunita.userId,
        amount: 8000,
        currency: 'INR',
        destination: {
          payoutType: 'BANK_ACCOUNT',
          bankName: 'HDFC Bank',
          accountNumberMasked: '•••• 8821',
          ifscCode: 'HDFC0001234',
          accountHolderName: 'Sunita Rao',
        },
        status: 'COMPLETED',
        processedBy: 'ADMIN',
        processedAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
        statusHistory: [
          { status: 'REQUESTED', timestamp: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000), actor: 'BEAUTICIAN' },
          { status: 'COMPLETED', timestamp: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000), actor: 'ADMIN', notes: 'UTR: CMS9182736410' },
        ],
      },
    ];

    for (const pr of payoutRequests) {
      await db.collection('payoutrequests').findOneAndUpdate(
        { payoutNumber: pr.payoutNumber },
        { $set: { ...pr, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
        { upsert: true }
      );
    }
  }

  // =========================================================================
  // 17. SEED BOOKINGS (TODAY LIVE OPERATIONS + PAST 30 DAYS ANALYTICS)
  // =========================================================================
  console.log('17. Seeding Comprehensive Bookings...');
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  const bookingBlueprints = [
    // --- TODAY LIVE OPERATIONS ---
    // 1. Confirmed / Unassigned (Ready for Admin to assign beautician)
    {
      mode: 'INSTANT',
      status: 'CONFIRMED',
      timeOffset: 60 * 60 * 1000,
      daysAgo: 0,
      srv: 'diamond-glow-radiance-facial',
      custIdx: 0,
      beaIdx: null,
      bookingNumber: 'BK-20261028-1001',
    },
    // 2. Assigned (Sunita Rao assigned for 2:00 PM today)
    {
      mode: 'SCHEDULED',
      status: 'ASSIGNED',
      timeOffset: 90 * 60 * 1000,
      daysAgo: 0,
      srv: 'moroccan-argan-oil-hair-spa',
      custIdx: 0,
      beaIdx: 0,
      bookingNumber: 'GR-2024-4821', // Matches beauticianApp mock booking
    },
    // 3. Arriving (Sunita Rao En Route to Client's Villa)
    {
      mode: 'SCHEDULED',
      status: 'ARRIVING',
      timeOffset: -10 * 60 * 1000,
      daysAgo: 0,
      srv: 'rica-white-chocolate-waxing-full-body',
      custIdx: 1,
      beaIdx: 0,
      bookingNumber: 'BK-20261028-1003',
    },
    // 4. Started / In Progress (Beautician arrived, Start OTP "1234" verified)
    {
      mode: 'SCHEDULED',
      status: 'STARTED',
      timeOffset: -40 * 60 * 1000,
      daysAgo: 0,
      srv: 'full-body-swedish-aromatherapy-massage',
      custIdx: 3,
      beaIdx: 0,
      bookingNumber: 'BK-20261028-1004',
      startOtpVerified: true,
    },
    // 5. Services Completed (Ready for customer End OTP "5678" verification)
    {
      mode: 'SCHEDULED',
      status: 'SERVICES_COMPLETED',
      timeOffset: -75 * 60 * 1000,
      daysAgo: 0,
      srv: 'hydra-deep-moisture-cleanse',
      custIdx: 2,
      beaIdx: 0,
      bookingNumber: 'BK-20261028-1005',
      startOtpVerified: true,
    },
    // 6. Completed Earlier Today
    {
      mode: 'SCHEDULED',
      status: 'COMPLETED',
      timeOffset: -180 * 60 * 1000,
      daysAgo: 0,
      srv: 'cocktail-party-sangeet-makeup',
      custIdx: 0,
      beaIdx: 0,
      bookingNumber: 'GR-2024-4822', // Matches beauticianApp mock completed booking
      startOtpVerified: true,
      endOtpVerified: true,
    },
    // 7. Completed Earlier Today (by Pooja Gupta)
    {
      mode: 'SCHEDULED',
      status: 'COMPLETED',
      timeOffset: -240 * 60 * 1000,
      daysAgo: 0,
      srv: 'crystal-rose-petal-pedicure-spa',
      custIdx: 4,
      beaIdx: 1,
      bookingNumber: 'BK-20261028-1007',
      startOtpVerified: true,
      endOtpVerified: true,
    },

    // --- UPCOMING SCHEDULED (TOMORROW & WEEKEND) ---
    {
      mode: 'SCHEDULED',
      status: 'CONFIRMED',
      timeOffset: 24 * 60 * 60 * 1000,
      daysAgo: 0,
      srv: 'hd-airbrush-bridal-glam-makeup',
      custIdx: 0,
      beaIdx: 0,
      bookingNumber: 'BK-20261029-1008',
    },
    {
      mode: 'SCHEDULED',
      status: 'ASSIGNED',
      timeOffset: 48 * 60 * 60 * 1000,
      daysAgo: 0,
      srv: 'keratin-protein-hair-smoothing',
      custIdx: 7,
      beaIdx: 2,
      bookingNumber: 'GR-2024-4824',
    },

    // --- PAST 30 DAYS HISTORY (FOR EARNINGS, TRENDS & RATINGS) ---
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 1, srv: 'diamond-glow-radiance-facial', custIdx: 1, beaIdx: 0 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 2, srv: 'hd-airbrush-bridal-glam-makeup', custIdx: 0, beaIdx: 0 },
    { mode: 'SCHEDULED', status: 'CANCELLED', daysAgo: 3, srv: 'rica-white-chocolate-waxing-full-body', custIdx: 3, beaIdx: 0, bookingNumber: 'GR-2024-4823' },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 4, srv: 'moroccan-argan-oil-hair-spa', custIdx: 2, beaIdx: 1 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 5, srv: 'full-body-swedish-aromatherapy-massage', custIdx: 5, beaIdx: 0 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 6, srv: 'crystal-rose-petal-pedicure-spa', custIdx: 0, beaIdx: 0 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 7, srv: 'o3-bridal-radiance-power-mask', custIdx: 4, beaIdx: 5 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 9, srv: 'cocktail-party-sangeet-makeup', custIdx: 0, beaIdx: 0 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 11, srv: 'diamond-glow-radiance-facial', custIdx: 6, beaIdx: 0 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 13, srv: 'honey-waxing-full-arms-legs', custIdx: 1, beaIdx: 1 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 15, srv: 'moroccan-argan-oil-hair-spa', custIdx: 0, beaIdx: 0 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 17, srv: 'full-body-swedish-aromatherapy-massage', custIdx: 3, beaIdx: 0 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 20, srv: 'hd-airbrush-bridal-glam-makeup', custIdx: 5, beaIdx: 5 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 22, srv: 'diamond-glow-radiance-facial', custIdx: 0, beaIdx: 0 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 25, srv: 'crystal-rose-petal-pedicure-spa', custIdx: 2, beaIdx: 1 },
    { mode: 'SCHEDULED', status: 'COMPLETED', daysAgo: 28, srv: 'rica-white-chocolate-waxing-full-body', custIdx: 0, beaIdx: 0 },
  ];

  let bookingCount = 0;
  for (let i = 0; i < bookingBlueprints.length; i += 1) {
    const bp = bookingBlueprints[i];
    const customer = seededCustomers[bp.custIdx % seededCustomers.length];
    const beautician = bp.beaIdx !== null ? seededBeauticians[bp.beaIdx % seededBeauticians.length] : null;
    const service = serviceMap.get(bp.srv) || Array.from(serviceMap.values())[0];

    const bookingDate = new Date(now - (bp.daysAgo || 0) * dayMs + (bp.timeOffset || 0));
    const dateStr = bookingDate.toISOString().slice(0, 10);
    const bookingNumber = bp.bookingNumber || `BK-${dateStr.replace(/-/g, '')}-${(1010 + i).toString()}`;

    const payableAmount = service.discountedPrice || service.price;
    const participantId = new mongoose.Types.ObjectId();
    const itemId = new mongoose.Types.ObjectId();

    const isAssigned = beautician !== null && bp.status !== 'CONFIRMED';
    const isCompleted = bp.status === 'COMPLETED';

    const bookingDoc = {
      bookingNumber,
      userId: customer.userId,
      accountOwnerId: customer.userId,
      schedulingMode: bp.mode,
      scheduledDate: dateStr,
      scheduledStartTime: bookingDate,
      scheduledEndTime: new Date(bookingDate.getTime() + service.durationMinMinutes * 60000),
      status: bp.status,
      paymentStatus: 'PAID',
      paymentMethod: i % 2 === 0 ? 'online' : 'wallet',
      preferredBeauticianCount: 1,
      assignedBeauticianCount: isAssigned ? 1 : 0,

      // Easy unified OTPs for seamless manual & API verification testing!
      startOtp: '1234',
      startOtpVerified: Boolean(bp.startOtpVerified || isCompleted),
      startOtpVerifiedAt: bp.startOtpVerified || isCompleted ? bookingDate : null,
      endOtp: '5678',
      endOtpVerified: Boolean(bp.endOtpVerified || isCompleted),
      endOtpVerifiedAt: bp.endOtpVerified || isCompleted ? new Date(bookingDate.getTime() + service.durationMinMinutes * 60000) : null,

      addressId: `addr_${customer.userId}_1`,
      addressSnapshot: {
        label: 'HOME',
        name: customer.name,
        phone: customer.phone,
        addressLine1: `Villa ${12 + (i % 20)}, Signature Enclave, Arera Colony`,
        addressLine2: 'Near Metro Station & 10 No. Market',
        city: 'Bhopal',
        state: 'Madhya Pradesh',
        pincode: '462016',
      },
      participants: [
        {
          _id: participantId,
          customerProfileId: customer.userId,
          name: customer.name,
          relationship: 'Self',
          gender: 'FEMALE',
          mobileNumber: customer.phone,
        },
      ],
      items: [
        {
          _id: itemId,
          participantId,
          customerProfileId: customer.userId,
          participantName: customer.name,
          itemType: 'SERVICE',
          serviceId: service.id.toString(),
          serviceName: service.name,
          categoryId: service.categoryId.toString(),
          basePrice: service.price,
          unitPrice: payableAmount,
          quantity: 1,
          totalPrice: payableAmount,
          durationMinutes: service.durationMinMinutes,
          assignedBeauticianId: isAssigned ? beautician.userId : null,
          assignedBeauticianName: isAssigned ? beautician.name : null,
          status: isCompleted ? 'COMPLETED' : isAssigned ? 'ASSIGNED' : 'PENDING',
          completedAt: isCompleted ? bookingDate : null,
        },
      ],
      beauticianAssignments: isAssigned
        ? [
            {
              beauticianId: beautician.userId,
              beauticianName: beautician.name,
              assignedItemIds: [itemId],
              assignmentStatus: isCompleted ? 'COMPLETED' : 'ASSIGNED',
              assignedBy: 'SYSTEM',
              assignedAt: new Date(bookingDate.getTime() - 30 * 60000),
            },
          ]
        : [],
      hygieneKit: {
        hygieneKitId: 'kit_standard_49',
        title: 'Safety & Hygiene Sealed Kit',
        unitPrice: 49,
        quantity: 1,
        total: 49,
      },
      pricing: {
        servicesSubtotal: service.price,
        upgradesTotal: 0,
        hygieneKitTotal: 49,
        subtotal: service.price + 49,
        membershipDiscount: service.price - payableAmount,
        couponDiscount: 0,
        walletDeduction: 0,
        pointsDeduction: 0,
        cashbackDeduction: 0,
        tax: Math.round(payableAmount * 0.05),
        totalSavings: service.price - payableAmount,
        payableAmount: payableAmount + 49 + Math.round(payableAmount * 0.05),
        cashbackEarned: Math.round(payableAmount * 0.05),
        pointsEarned: 100,
      },
      cancellation:
        bp.status === 'CANCELLED'
          ? {
              cancelledAt: bookingDate,
              cancelledBy: 'CUSTOMER',
              reason: 'Sudden family travel conflict',
              fee: 0,
              feeWaived: true,
              waiveReason: 'Cancelled well ahead of lead time policy',
            }
          : null,
      statusHistory: [
        { status: 'CONFIRMED', timestamp: new Date(bookingDate.getTime() - 40 * 60000), actor: 'CUSTOMER' },
        ...(isAssigned ? [{ status: 'ASSIGNED', timestamp: new Date(bookingDate.getTime() - 25 * 60000), actor: 'SYSTEM' }] : []),
        ...(bp.status !== 'CONFIRMED' && bp.status !== 'ASSIGNED'
          ? [{ status: bp.status, timestamp: bookingDate, actor: 'SYSTEM' }]
          : []),
      ],
      createdAt: bookingDate,
      updatedAt: bookingDate,
    };

    await db.collection('bookings').findOneAndUpdate(
      { bookingNumber },
      { $set: bookingDoc },
      { upsert: true }
    );
    bookingCount += 1;
  }
  console.log(`Bookings seeded: ${bookingCount}`);

  // =========================================================================
  // 18. SEED BOOKING SLOTS (TODAY + NEXT 7 DAYS)
  // =========================================================================
  console.log('18. Seeding Available Booking Slots...');
  const timeHours = [9, 11, 13, 15, 17, 19];
  let slotCount = 0;
  for (let dayOffset = 0; dayOffset <= 7; dayOffset += 1) {
    const slotDay = new Date(now + dayOffset * dayMs);
    const dateStr = slotDay.toISOString().slice(0, 10);

    for (const h of timeHours) {
      const startAt = new Date(slotDay);
      startAt.setHours(h, 0, 0, 0);
      const endAt = new Date(startAt.getTime() + 90 * 60000);

      const topBeautician = seededBeauticians[0];
      await db.collection('slots').findOneAndUpdate(
        { date: dateStr, startAt },
        {
          $set: {
            date: dateStr,
            startAt,
            endAt,
            beauticianId: topBeautician.userId,
            minBookings: 1,
            maxBookings: 2,
            bookedCount: dayOffset === 0 && h < 14 ? 1 : 0,
            status: 'ACTIVE',
            isBookable: true,
            notes: 'High-demand citywide slot',
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true }
      );
      slotCount += 1;
    }
  }
  console.log(`Slots seeded: ${slotCount}`);

  // =========================================================================
  // 19. SEED MARKETING BANNERS (6 HIGH QUALITY BANNERS)
  // =========================================================================
  console.log('19. Seeding Promotional Banners...');
  const bannerDefs = [
    {
      title: 'Grand Wedding & Bridal Season Glam',
      description: 'Up to 35% OFF on Luxury HD Airbrush Bridal & Sangeet Makeovers',
      imageUrl: 'https://images.unsplash.com/photo-1487412720507-e7ab37603c6f?w=1000&auto=format&fit=crop&q=80',
      deepLinkType: 'CATEGORY',
      deepLinkId: categoryMap.get('bridal-makeup')?.toString(),
      displayOrder: 1,
      isActive: true,
    },
    {
      title: 'Get 50% OFF Your First Doorstep Salon',
      description: 'Use code FIRST50 on Diamond Facials & Hair Spas',
      imageUrl: 'https://images.unsplash.com/photo-1560066984-138dadb4c035?w=1000&auto=format&fit=crop&q=80',
      deepLinkType: 'SERVICE',
      deepLinkId: srvFacial?.id?.toString(),
      displayOrder: 2,
      isActive: true,
    },
    {
      title: 'Glow Club VIP Pass – Save ₹500 Every Month',
      description: 'Unlimited 20% discounts + Free hygiene kits + Priority slots',
      imageUrl: 'https://images.unsplash.com/photo-1544161515-4ab6ce6db874?w=1000&auto=format&fit=crop&q=80',
      deepLinkType: 'NONE',
      displayOrder: 3,
      isActive: true,
    },
    {
      title: 'Monsoon Skin Hydration & De-Tan Therapy',
      description: 'Herbal anti-humidity facials starting at just ₹1,199',
      imageUrl: 'https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=1000&auto=format&fit=crop&q=80',
      deepLinkType: 'CATEGORY',
      deepLinkId: categoryMap.get('facial-skincare')?.toString(),
      displayOrder: 4,
      isActive: true,
    },
    {
      title: 'Full Body Waxing with Italian White Chocolate Rica',
      description: 'Gentle, painless and soothing skin glow at your doorstep',
      imageUrl: 'https://images.unsplash.com/photo-1516975080664-ed2fc6a32937?w=1000&auto=format&fit=crop&q=80',
      deepLinkType: 'SERVICE',
      deepLinkId: srvWax?.id?.toString(),
      displayOrder: 5,
      isActive: true,
    },
    {
      title: 'Crystal Rose Petal Pedicure & Foot Spa',
      description: 'Pamper tired feet with sea salt soak & callous smoothing',
      imageUrl: 'https://images.unsplash.com/photo-1604654894610-df63bc536371?w=1000&auto=format&fit=crop&q=80',
      deepLinkType: 'SERVICE',
      deepLinkId: srvPedi?.id?.toString(),
      displayOrder: 6,
      isActive: true,
    },
  ];

  for (const b of bannerDefs) {
    await db.collection('banners').findOneAndUpdate(
      { title: b.title },
      { $set: { ...b, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
  }
  console.log(`Banners seeded: ${bannerDefs.length}`);

  // =========================================================================
  // 20. SEED BLOGS, FAQS & REVIEWS
  // =========================================================================
  console.log('20. Seeding Blogs, FAQs & Reviews...');
  const blogDefs = [
    {
      title: 'How to Prepare Your Skin for a Flawless Bridal Glow',
      slug: 'how-to-prepare-skin-for-bridal-glow',
      summary: 'Essential 4-week skincare ritual to achieve healthy, illuminated skin for your big day.',
      content:
        'Preparing your skin for wedding celebrations requires consistency. Begin with deep hydra-exfoliation 4 weeks before, follow up with botanical antioxidant serums, and schedule gentle diamond facials to ensure makeup glides seamlessly.',
      coverImageUrl: 'https://images.unsplash.com/photo-1487412720507-e7ab37603c6f?w=600',
      tags: ['Bridal', 'Skincare', 'GlowTips'],
      status: 'PUBLISHED',
      likesCount: 142,
      readTimeMinutes: 4,
      publishedAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
    },
    {
      title: 'Why Rica Waxing is 100% Better Than Regular Sugar Wax',
      slug: 'why-rica-waxing-is-better-than-sugar-wax',
      summary: 'Discover the Italian liposoluble formula that delivers painless hair removal without redness.',
      content:
        'Rica wax is enriched with glyceryl rosinate, vegetable oils, and titanium dioxide. Unlike sugar waxes, it adheres only to hair shafts rather than pulling the upper skin layer, drastically cutting discomfort.',
      coverImageUrl: 'https://images.unsplash.com/photo-1516975080664-ed2fc6a32937?w=600',
      tags: ['Waxing', 'Hygiene', 'BodyCare'],
      status: 'PUBLISHED',
      likesCount: 98,
      readTimeMinutes: 3,
      publishedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    },
    {
      title: 'The Science of Keratin Smoothing & Post-Care Rituals',
      slug: 'science-of-keratin-smoothing-and-care',
      summary: 'How keratin infusions restore damaged hair bonds and maintain frizz-free gloss.',
      content:
        'Environmental humidity and heat styling deplete natural keratin. Infusing hydrolyzed micro-proteins rebuilds hair cortex integrity and locks in mirror shine for months.',
      coverImageUrl: 'https://images.unsplash.com/photo-1560066984-138dadb4c035?w=600',
      tags: ['HairCare', 'Keratin', 'SalonStyle'],
      status: 'PUBLISHED',
      likesCount: 76,
      readTimeMinutes: 5,
      publishedAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000),
    },
  ];

  for (const bl of blogDefs) {
    await db.collection('blogs').findOneAndUpdate(
      { slug: bl.slug },
      { $set: { ...bl, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
  }

  const faqDefs = [
    {
      question: 'How do doorstep salon appointments work?',
      answer: 'Our certified beautician arrives at your home with a sanitized single-use kit and all equipment. You simply provide a chair and power outlet.',
      category: 'General',
      displayOrder: 1,
    },
    {
      question: 'Are all hygiene tools single-use and sterile?',
      answer: 'Yes! Every service includes our sealed Hygiene Kit containing disposable sheets, gloves, masks, and sterilized stainless tools.',
      category: 'Safety',
      displayOrder: 2,
    },
    {
      question: 'What is the start and end OTP system?',
      answer: 'When the beautician arrives, share your 4-digit Start OTP ("1234") to begin. Upon service completion, verify your End OTP ("5678") to complete the booking.',
      category: 'Booking',
      displayOrder: 3,
    },
    {
      question: 'How does the Glow Club membership benefit me?',
      answer: 'Members enjoy flat 15-25% discounts on all bookings, free hygiene kits, priority beautician assignment, and bonus reward points.',
      category: 'Membership',
      displayOrder: 4,
    },
    {
      question: 'Can I book for multiple family members together?',
      answer: 'Yes! Under your profile, add multiple family members (Self, Mom, Sister, etc.) and assign customized services to each in a single checkout.',
      category: 'Booking',
      displayOrder: 5,
    },
  ];

  for (const f of faqDefs) {
    await db.collection('faqs').findOneAndUpdate(
      { question: f.question },
      { $set: { ...f, isActive: true, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
  }

  // Customer Reviews
  const reviewDefs = [
    {
      userName: 'Riya Sharma',
      serviceName: 'Diamond Glow Radiance Facial',
      rating: 5,
      title: 'Amazing instant wedding glow!',
      comment: 'Sunita was phenomenal! Very professional, brought sealed hygiene sheets, and my face is literally glowing. Best doorstep salon experience ever.',
      status: 'APPROVED',
    },
    {
      userName: 'Pooja Agarwal',
      serviceName: 'Rica White Chocolate Waxing',
      rating: 5,
      title: 'Painless and super clean',
      comment: 'Completely painless experience compared to other parlors. The beautician was gentle, quick, and left zero sticky residue.',
      status: 'APPROVED',
    },
    {
      userName: 'Sneha Deshmukh',
      serviceName: 'Moroccan Argan Oil Hair Spa',
      rating: 5,
      title: 'Softest hair in months',
      comment: 'The steam mist massage was heavenly. My split ends feel nourished and the lavender fragrance lasted for days!',
      status: 'APPROVED',
    },
    {
      userName: 'Sunita Kapoor',
      serviceName: 'Crystal Rose Petal Pedicure',
      rating: 5,
      title: 'Ultimate luxury foot pampering',
      comment: 'Felt like a 5-star hotel spa at home. Loved the rose salt scrub and heel buffer.',
      status: 'APPROVED',
    },
  ];

  for (const r of reviewDefs) {
    await db.collection('reviews').findOneAndUpdate(
      { userName: r.userName, serviceName: r.serviceName },
      { $set: { ...r, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
  }

  // =========================================================================
  // 21. SEED SUPPORT TICKETS (READY FOR ADMIN SUPPORT TESTING)
  // =========================================================================
  console.log('21. Seeding Support Tickets...');
  const ticketDefs = [
    {
      ticketNumber: 'TCK-881920',
      subject: 'Query regarding Glow Club VIP annual billing',
      description: 'I would like to know if complementary cleanups carry over to the next month.',
      userName: 'Riya Sharma',
      userPhone: '9876500001',
      priority: 'MEDIUM',
      status: 'IN_PROGRESS',
      category: 'Billing',
      assignedTo: 'Admin Support',
      messages: [
        { sender: 'USER', message: 'Hi! If I don’t use my free cleanup this month, does it roll over?', createdAt: new Date(Date.now() - 6 * 60 * 60 * 1000) },
        { sender: 'AGENT', message: 'Hello Riya! Yes, complimentary membership services have a 60-day rollover window.', createdAt: new Date(Date.now() - 4 * 60 * 60 * 1000) },
      ],
    },
    {
      ticketNumber: 'TCK-771822',
      subject: 'Reschedule request for upcoming bridal hair spa',
      description: 'Need to push appointment from 2 PM to 4 PM due to flight delay.',
      userName: 'Pooja Agarwal',
      userPhone: '9930128910',
      priority: 'HIGH',
      status: 'OPEN',
      category: 'Booking',
      assignedTo: 'Operations Desk',
      messages: [
        { sender: 'USER', message: 'Can my booking today at 2 PM be rescheduled to 4 PM? My flight landed late.', createdAt: new Date(Date.now() - 30 * 60 * 1000) },
      ],
    },
    {
      ticketNumber: 'TCK-661204',
      subject: 'Feedback on wonderful beautician Sunita Rao',
      description: 'Client expressing praise for courteous service and sterile hygiene standards.',
      userName: 'Sneha Deshmukh',
      userPhone: '9845012891',
      priority: 'LOW',
      status: 'RESOLVED',
      category: 'Feedback',
      resolutionNotes: 'Compliment recorded on Beautician Sunita Rao performance file.',
      messages: [
        { sender: 'USER', message: 'Sunita did a fabulous job today! Please pass on my appreciation.', createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000) },
        { sender: 'AGENT', message: 'Thank you Sneha! Sunita has received your kind words and a performance perk.', createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      ],
    },
  ];

  for (const t of ticketDefs) {
    await db.collection('tickets').findOneAndUpdate(
      { ticketNumber: t.ticketNumber },
      { $set: { ...t, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
  }

  // =========================================================================
  // 22. SEED IN-APP NOTIFICATIONS
  // =========================================================================
  console.log('22. Seeding Notifications...');
  if (riya) {
    const notifications = [
      {
        userId: riya.userIdObj,
        audience: 'SINGLE_USER',
        title: 'Beautician Sunita Rao is En Route! 🚗',
        body: 'Your beautician has started her journey and will reach your address in ~15 minutes.',
        channel: 'IN_APP',
        read: false,
        data: { bookingNumber: 'BK-20261028-1003' },
      },
      {
        userId: riya.userIdObj,
        audience: 'SINGLE_USER',
        title: '₹200 Cashback Added to Your Wallet! 🎁',
        body: 'Congratulations! Your festive wedding reward cashback has been credited to your GetReady Wallet.',
        channel: 'IN_APP',
        read: false,
        data: { amount: 200 },
      },
      {
        userId: riya.userIdObj,
        audience: 'SINGLE_USER',
        title: 'Welcome to Glow Club Platinum VIP! 👑',
        body: 'Enjoy 25% off all year round, free hygiene kits, and 3,000 welcome bonus reward points.',
        channel: 'IN_APP',
        read: true,
        data: { plan: 'VIP_ANNUAL' },
      },
      {
        userId: riya.userIdObj,
        audience: 'SINGLE_USER',
        title: 'Your OTP for Diamond Facial is 1234 🔐',
        body: 'Share this start code with your beautician when she arrives at your door.',
        channel: 'IN_APP',
        read: true,
        data: { otp: '1234' },
      },
    ];

    for (const n of notifications) {
      await db.collection('notifications').findOneAndUpdate(
        { userId: n.userId, title: n.title },
        { $set: { ...n, deletedAt: null, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
        { upsert: true }
      );
    }
  }

  // =========================================================================
  // 23. SEED ACTIVE CARTS (READY FOR IMMEDIATE CHECKOUT TESTING)
  // =========================================================================
  console.log('23. Seeding Sample Cart for Fast Checkout Testing...');
  if (riya && srvFacial && srvHair) {
    await db.collection('carts').findOneAndUpdate(
      { userId: riya.userId },
      {
        $set: {
          userId: riya.userId,
          currency: 'INR',
          items: [
            {
              _id: new mongoose.Types.ObjectId(),
              itemType: 'SERVICE',
              refId: srvFacial.id,
              quantity: 1,
              snapshot: {
                name: srvFacial.name,
                thumbnail: srvFacial.images?.[0]?.url,
                durationLabel: `${srvFacial.durationMinMinutes} mins`,
                badges: ['POPULAR'],
                unitPrice: srvFacial.discountedPrice || srvFacial.price,
                mrp: srvFacial.price,
                rating: srvFacial.ratingAvg,
                homeVisitFee: 0,
                extraCharge: 0,
              },
            },
            {
              _id: new mongoose.Types.ObjectId(),
              itemType: 'SERVICE',
              refId: srvHair.id,
              quantity: 1,
              snapshot: {
                name: srvHair.name,
                thumbnail: srvHair.images?.[0]?.url,
                durationLabel: `${srvHair.durationMinMinutes} mins`,
                badges: ['SILK_FINISH'],
                unitPrice: srvHair.discountedPrice || srvHair.price,
                mrp: srvHair.price,
                rating: srvHair.ratingAvg,
                homeVisitFee: 0,
                extraCharge: 0,
              },
            },
          ],
          hygieneKit: { count: 1 },
          benefits: {
            couponCode: 'FIRST50',
            usePoints: false,
            useCashback: false,
            membershipOptIn: false,
          },
          updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );
  }

  console.log('==================================================');
  console.log('MASTER DATABASE SEEDING COMPLETED SUCCESSFULLY!');
  console.log('==================================================');
  console.log('Ready test accounts:');
  console.log('  1. Super Admin: admin@getready.com / Admin@123');
  console.log('  2. Primary Beautician: Sunita Rao (Phone: 9876543210, OTP: 123456, Balance: ₹12,450.80)');
  console.log('  3. Secondary Beautician: Pooja Gupta (Phone: 9876511222, OTP: 123456)');
  console.log('  4. Primary Customer: Riya Sharma (Phone: 9876500001, OTP: 123456, VIP Member, Balance: ₹3,500)');
  console.log('  5. Secondary Customer: Pooja Agarwal (Phone: 9930128910, OTP: 123456)');
  console.log('  6. Booking OTPs: Start OTP = "1234", End OTP = "5678"');
  console.log('  7. Active Coupons: FIRST50, GLOW20, WEDDING500, FLAT100, FESTIVE15, VIPCLUB');
  console.log('==================================================');

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('[FATAL MASTER SEED ERROR]:', err);
  process.exit(1);
});
