import { Router } from 'express';
import { config } from '../config/index.js';
import { ApiResponse } from '@getready/errors';
import { IDENTITY_HEADERS } from '../middleware/auth.js';

/**
 * Admin global search: GET /api/v1/admin/search?q=term&limit=5
 *
 * Fans out to each domain service's existing admin list endpoint in parallel,
 * normalises hits to { type, id, title, subtitle, badge }, and returns grouped results.
 * - Each source has its own timeout; a slow/down service yields a partial result, never a failure.
 * - Identical queries within CACHE_TTL_MS are served from a small in-memory LRU.
 * Access is admin-only via the gateway access guard (any `/admin/` path segment).
 */

const SOURCE_TIMEOUT_MS = 1500;
const CACHE_TTL_MS = 15_000;
const CACHE_MAX = 200;
const MIN_QUERY = 2;
const MAX_QUERY = 64;

const list = (res) => (Array.isArray(res?.data) ? res.data : res?.data?.items || []);
const total = (res, items) => res?.meta?.total ?? res?.data?.meta?.total ?? items.length;
const joinParts = (...parts) => parts.filter(Boolean).join(' · ');

const SOURCES = [
  {
    type: 'customer',
    label: 'Customers',
    service: 'user',
    path: '/api/v1/users',
    params: { role: 'customer' },
    map: (u) => ({ id: u._id || u.id, title: u.name || 'Unnamed customer', subtitle: joinParts(u.phone, u.email), badge: u.status }),
  },
  {
    type: 'beautician',
    label: 'Beauticians',
    service: 'beautician',
    path: '/api/v1/beautician-profiles',
    map: (b) => ({
      id: b._id || b.id,
      title: b.user?.name || b.name || 'Unnamed beautician',
      subtitle: joinParts(b.user?.phone, b.operationalArea || b.address?.city),
      badge: b.status,
    }),
  },
  {
    type: 'booking',
    label: 'Bookings',
    service: 'booking',
    path: '/api/v1/bookings/admin',
    map: (b) => ({
      id: b._id || b.id,
      title: `#${b.bookingNumber || String(b._id).slice(-6)}`,
      subtitle: joinParts(b.addressSnapshot?.name, b.scheduledDate, b.scheduledTime),
      badge: b.status,
    }),
  },
  {
    type: 'service',
    label: 'Services',
    service: 'catalog',
    path: '/api/v1/services',
    map: (s) => ({ id: s._id || s.id, title: s.name, subtitle: s.price != null ? `₹${s.price}` : s.slug, badge: s.status }),
  },
  {
    type: 'category',
    label: 'Categories',
    service: 'catalog',
    path: '/api/v1/categories',
    map: (c) => ({ id: c._id || c.id, title: c.name, subtitle: c.slug, badge: c.isActive === false ? 'INACTIVE' : undefined }),
  },
  {
    type: 'package',
    label: 'Packages',
    service: 'catalog',
    path: '/api/v1/packages',
    map: (p) => ({ id: p._id || p.id, title: p.name, subtitle: p.price != null ? `₹${p.price}` : undefined, badge: p.status }),
  },
  {
    type: 'ticket',
    label: 'Support Tickets',
    service: 'content',
    path: '/api/v1/tickets',
    map: (t) => ({
      id: t._id || t.id,
      title: joinParts(t.ticketNumber, t.subject),
      subtitle: joinParts(t.userName, t.priority),
      badge: t.status,
    }),
  },
];

// Tiny LRU: Map keeps insertion order, so re-inserting on hit moves the key to the newest slot
const cache = new Map();
function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  cache.delete(key);
  cache.set(key, hit);
  return hit.value;
}
function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

async function querySource(source, q, limit, headers) {
  const baseUrl = config.services[source.service];
  const qs = new URLSearchParams({ ...source.params, search: q, limit: String(limit), page: '1' });
  const res = await fetch(`${baseUrl}${source.path}?${qs}`, {
    headers,
    signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${source.type} responded ${res.status}`);
  const json = await res.json();
  const items = list(json);
  return {
    type: source.type,
    label: source.label,
    total: total(json, items),
    items: items.slice(0, limit).map((row) => ({ type: source.type, ...source.map(row) })),
  };
}

export function createAdminSearchRouter() {
  const router = Router();

  router.get('/', async (req, res) => {
    const startedAt = Date.now();
    const q = String(req.query.q || '').trim().slice(0, MAX_QUERY);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 5, 1), 10);
    const types = req.query.types ? new Set(String(req.query.types).split(',')) : null;

    if (q.length < MIN_QUERY) {
      return ApiResponse.success(res, { query: q, groups: [], total: 0, partial: [], tookMs: 0 }, 'Query too short');
    }

    const sources = types ? SOURCES.filter((s) => types.has(s.type)) : SOURCES;
    const cacheKey = `${q.toLowerCase()}|${limit}|${sources.map((s) => s.type).join(',')}`;
    const cached = cacheGet(cacheKey);
    if (cached) {
      res.set('X-Cache', 'HIT');
      return ApiResponse.success(res, { ...cached, tookMs: Date.now() - startedAt }, 'Search results');
    }

    // Identity comes from the verified token only (set by gatewayIdentityMiddleware)
    const headers = { accept: 'application/json', 'x-correlation-id': req.correlationId || '', 'x-request-id': req.requestId || '' };
    IDENTITY_HEADERS.forEach((h) => {
      if (req.headers[h]) headers[h] = req.headers[h];
    });

    const settled = await Promise.allSettled(sources.map((s) => querySource(s, q, limit, headers)));
    const groups = [];
    const partial = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        if (r.value.items.length) groups.push(r.value);
      } else {
        partial.push(sources[i].type);
        req.log?.warn?.({ err: r.reason?.message, source: sources[i].type }, 'admin search source failed');
      }
    });

    const payload = { query: q, groups, total: groups.reduce((n, g) => n + g.total, 0), partial };
    // Only cache complete answers so a transient outage isn't pinned for the TTL
    if (!partial.length) cacheSet(cacheKey, payload);
    res.set('X-Cache', 'MISS');
    return ApiResponse.success(res, { ...payload, tookMs: Date.now() - startedAt }, 'Search results');
  });

  return router;
}
