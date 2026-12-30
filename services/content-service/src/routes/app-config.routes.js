import { Router } from 'express';
import multer from 'multer';
import mongoose from 'mongoose';
import { ApiResponse, AppError, HttpStatus, ErrorCodes } from '@getready/errors';
import { defaultStorageService } from '@getready/storage';
import { contentCache } from '../cache/content.cache.js';

/**
 * Admin-controlled app config (currently the launch splash for each app).
 * GET  /app-config/splash?app=customer|beautician  — public, cacheable
 * GET  /app-config                                 — admin (full doc)
 * PUT  /app-config/splash/:app                     — admin, multipart field `file` (image/gif/video)
 */
const APPS = ['customer', 'beautician'];
const splashSchema = new mongoose.Schema(
  {
    isActive: { type: Boolean, default: false },
    mediaUrl: { type: String, default: null },
    mediaType: { type: String, enum: ['image', 'gif', 'video'], default: 'image' },
    backgroundColor: { type: String, default: '#FFFFFF' },
    durationMs: { type: Number, default: 2500, min: 1000, max: 10000 },
    updatedAt: { type: Date, default: null },
  },
  { _id: false },
);
const appConfigSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'default', unique: true },
    // Free-form, admin-edited content for the customer app's Become a Partner page.
    partnerProgram: { type: mongoose.Schema.Types.Mixed, default: null },
    splash: {
      customer: { type: splashSchema, default: () => ({}) },
      beautician: { type: splashSchema, default: () => ({}) },
    },
  },
  { timestamps: true },
);
export const AppConfigModel = mongoose.models.AppConfig || mongoose.model('AppConfig', appConfigSchema);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm))$/.test(file.mimetype)) return cb(null, true);
    const err = new Error('Splash must be a JPEG/PNG/WEBP/GIF image or an MP4/WEBM video.');
    err.statusCode = 400;
    err.code = 'VALIDATION_ERROR';
    return cb(err);
  },
});

const ADMIN = new Set(['admin', 'super_admin']);
const requireAdmin = (req) => {
  if (!ADMIN.has(String(req.headers['x-user-role'] || req.user?.role || '').toLowerCase())) {
    throw new AppError('Admin access required', HttpStatus.FORBIDDEN, ErrorCodes.FORBIDDEN);
  }
};
const getDoc = async () =>
  AppConfigModel.findOneAndUpdate({ key: 'default' }, { $setOnInsert: { key: 'default' } }, { upsert: true, new: true });

export function createAppConfigRoutes(storage = defaultStorageService) {
  const router = Router();

  router.get('/splash', async (req, res) => {
    const app = APPS.includes(req.query.app) ? req.query.app : 'customer';
    const doc = await AppConfigModel.findOne({ key: 'default' }).lean();
    const splash = doc?.splash?.[app] || { isActive: false };
    res.set('Cache-Control', 'public, max-age=60');
    return ApiResponse.success(res, splash.isActive && splash.mediaUrl ? splash : { isActive: false }, 'Splash config');
  });

  router.get('/', async (req, res) => {
    requireAdmin(req);
    return ApiResponse.success(res, await getDoc(), 'App config');
  });

  router.put('/splash/:app', upload.single('file'), async (req, res) => {
    requireAdmin(req);
    const { app } = req.params;
    if (!APPS.includes(app)) throw new AppError('Unknown app', HttpStatus.BAD_REQUEST, ErrorCodes.VALIDATION_ERROR);
    const doc = await getDoc();
    const current = doc.splash?.[app]?.toObject?.() || {};
    const next = { ...current, updatedAt: new Date() };
    const b = req.body || {};
    if (b.isActive !== undefined) next.isActive = b.isActive === true || b.isActive === 'true';
    if (/^#[0-9a-fA-F]{6}$/.test(b.backgroundColor || '')) next.backgroundColor = b.backgroundColor;
    if (b.durationMs !== undefined) next.durationMs = Math.min(10000, Math.max(1000, Number(b.durationMs) || 2500));
    if (b.removeMedia === 'true') next.mediaUrl = null;
    if (req.file) {
      const up = await storage.upload(req.file, 'app-config/splash', true);
      next.mediaUrl = up.url;
      next.mediaType = req.file.mimetype.startsWith('video/') ? 'video' : req.file.mimetype === 'image/gif' ? 'gif' : 'image';
    }
    doc.set(`splash.${app}`, next);
    await doc.save();
    return ApiResponse.success(res, doc, 'Splash updated');
  });

  // ── Become a Partner page (customer app) ────────────────────────────────────
  const PP_CACHE_KEY = 'app-config:partner-program';
  const PP_TTL_SECONDS = 300;
  const SOCIAL_PLATFORMS = ['instagram', 'youtube', 'facebook', 'whatsapp', 'telegram', 'twitter', 'linkedin', 'website'];
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);

  // Whitelists every field so admin input can never inject arbitrary keys or javascript: links.
  const sanitizePartnerProgram = (p = {}, prev = {}) => ({
    header: { title: str(p.header?.title, 80), subtitle: str(p.header?.subtitle, 120) },
    hero: {
      titleLine1: str(p.hero?.titleLine1, 80),
      titleHighlight: str(p.hero?.titleHighlight, 40),
      subtitle: str(p.hero?.subtitle, 200),
      imageUrl: /^https?:\/\//i.test(p.hero?.imageUrl || '') ? p.hero.imageUrl : prev.hero?.imageUrl || null,
    },
    // Three headline numbers on the banner, e.g. Partners / Avg per month / Avg rating.
    stats: list(p.stats, 4).map((s) => ({ value: str(s?.value, 20), label: str(s?.label, 30) })),
    benefitsTitle: str(p.benefitsTitle, 60),
    benefits: list(p.benefits, 8).map((b) => ({ title: str(b?.title, 60), description: str(b?.description, 200) })),
    stepsTitle: str(p.stepsTitle, 60),
    steps: list(p.steps, 8).map((s) => ({
      emoji: str(s?.emoji, 8),
      title: str(s?.title, 60),
      description: str(s?.description, 200),
    })),
    communityTitle: str(p.communityTitle, 60),
    community: list(p.community, 10)
      .map((l) => ({
        platform: SOCIAL_PLATFORMS.includes(l?.platform) ? l.platform : 'website',
        label: str(l?.label, 30),
        url: str(l?.url, 300),
      }))
      .filter((l) => /^https?:\/\//i.test(l.url)),
    ctaLabel: str(p.ctaLabel, 30) || 'Apply now',
  });

  router.get('/partner-program', async (req, res) => {
    const cached = await contentCache.get(PP_CACHE_KEY);
    res.set('Cache-Control', 'public, max-age=60');
    if (cached) return ApiResponse.success(res, cached, 'Partner program');
    const doc = await AppConfigModel.findOne({ key: 'default' }).select('partnerProgram').lean();
    const data = doc?.partnerProgram || null;
    if (data) await contentCache.set(PP_CACHE_KEY, data, PP_TTL_SECONDS);
    return ApiResponse.success(res, data, 'Partner program');
  });

  // JSON body in field `data` (multipart) or the body itself; optional hero image in `file`.
  router.put('/partner-program', upload.single('file'), async (req, res) => {
    requireAdmin(req);
    let body = req.body || {};
    if (typeof body.data === 'string') {
      try {
        body = JSON.parse(body.data);
      } catch {
        throw new AppError('Invalid JSON in "data"', HttpStatus.BAD_REQUEST, ErrorCodes.VALIDATION_ERROR);
      }
    }
    const doc = await getDoc();
    const next = sanitizePartnerProgram(body, doc.partnerProgram || {});
    if (req.file && req.file.mimetype.startsWith('image/')) {
      const up = await storage.upload(req.file, 'app-config/partner', true);
      next.hero.imageUrl = up.url;
    }
    doc.partnerProgram = next;
    doc.markModified('partnerProgram');
    await doc.save();
    await contentCache.del(PP_CACHE_KEY); // one key — never a global flush
    return ApiResponse.success(res, next, 'Partner program saved');
  });

  return router;
}
