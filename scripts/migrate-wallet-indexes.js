/**
 * One-time migration: drop the legacy unique index `userId_1` on `wallets`.
 *
 * The schema declares a compound unique index { userId, walletType } so a user
 * can hold both a CUSTOMER and a BEAUTICIAN wallet. Databases created before
 * that change still carry the old single-field unique index on userId, which
 * caps a user at one wallet row: `getOrCreateForUser` then misses the existing
 * row (it filters by walletType), tries to insert, and fails with E11000 — the
 * 500 seen on GET /api/v1/wallet/me for a user who already has a beautician
 * wallet.
 *
 * Safe to re-run: it reports and exits when the legacy index is already gone.
 *
 * Usage: node scripts/migrate-wallet-indexes.js [--dry-run]
 */
import dotenv from 'dotenv';
dotenv.config();

import mongoose from 'mongoose';

const LEGACY_INDEX = 'userId_1';
const REQUIRED_INDEX = 'userId_1_walletType_1';

const mongoUri = process.env.DATABASE_URI;
const dryRun = process.argv.includes('--dry-run');

if (!mongoUri) {
  console.error('[ERROR]: DATABASE_URI environment variable is required.');
  process.exit(1);
}

async function migrate() {
  console.log('Connecting to MongoDB...');
  await mongoose.connect(mongoUri);
  console.log(`Connected to MongoDB (${mongoose.connection.name})`);

  const wallets = mongoose.connection.db.collection('wallets');
  const indexes = await wallets.indexes();
  const names = indexes.map((i) => i.name);

  if (!names.includes(LEGACY_INDEX)) {
    console.log(`Legacy index "${LEGACY_INDEX}" is not present. Nothing to do.`);
    await mongoose.disconnect();
    return;
  }

  // Never drop the legacy index before the correct one is in place, or wallets
  // would be left with no uniqueness guarantee at all.
  if (!names.includes(REQUIRED_INDEX)) {
    throw new Error(
      `Refusing to drop "${LEGACY_INDEX}": required index "${REQUIRED_INDEX}" is missing. ` +
        'Start wallet-service once (it builds schema indexes) and re-run.',
    );
  }

  const duplicates = await wallets
    .aggregate([
      { $group: { _id: '$userId', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray();
  if (duplicates.length) {
    console.log(`Note: ${duplicates.length} user(s) already hold more than one wallet row.`);
  }

  if (dryRun) {
    console.log(`[dry-run] Would drop index "${LEGACY_INDEX}" from wallets.`);
  } else {
    await wallets.dropIndex(LEGACY_INDEX);
    console.log(`Dropped legacy index "${LEGACY_INDEX}" from wallets.`);
  }

  await mongoose.disconnect();
  console.log('Done.');
}

migrate().catch(async (err) => {
  console.error('[ERROR]:', err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
