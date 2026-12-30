import { ApiResponse, HttpStatus, ErrorCodes } from '@getready/errors';

/**
 * Gateway access policy (deny-by-default).
 *
 * Every /api/v1 request is matched against RULES in order; the first match wins.
 * Anything not matched requires an authenticated user. Downstream services still
 * perform their own ownership checks; this layer only decides *who may call* a route.
 */

export const ACCESS = Object.freeze({
  PUBLIC: 'PUBLIC',
  AUTH: 'AUTH',
  ADMIN: 'ADMIN',
  CATALOG_EDITOR: 'CATALOG_EDITOR',
});

const ADMIN_ROLES = new Set(['admin', 'super_admin']);
const CATALOG_EDITOR_ROLES = new Set(['admin', 'super_admin', 'beautician']);

const ANY = null;
const GET = ['GET', 'HEAD'];
const WRITE = ['POST', 'PUT', 'PATCH', 'DELETE'];

const rule = (methods, pattern, access) => ({ methods, pattern, access });

// Paths are matched relative to /api/v1 (e.g. "/categories/public").
const RULES = [
  // â”€â”€ Public: authentication & payment provider webhooks (signature-verified downstream)
  rule(ANY, /^\/auth(\/|$)/, ACCESS.PUBLIC),
  rule(['POST'], /^\/payments\/webhook$/, ACCESS.PUBLIC),
  rule(['POST'], /^\/wallet\/webhook\/razorpay$/, ACCESS.PUBLIC),

  // â”€â”€ Public: read-only catalog & content used by the customer app before login and by the website
  rule(GET, /^\/home\/(banners|feed)$/, ACCESS.PUBLIC),
  rule(GET, /^\/(categories|services|packages)\/public(\/|$)/, ACCESS.PUBLIC),
  rule(GET, /^\/filters\/public$/, ACCESS.PUBLIC),
  rule(GET, /^\/hygiene-kits\/(default|active)$/, ACCESS.PUBLIC),
  rule(GET, /^\/(banners|marketing|content\/banners)\/active$/, ACCESS.PUBLIC),
  rule(GET, /^\/(blogs|content\/blogs)(\/home)?$/, ACCESS.PUBLIC),
  rule(GET, /^\/(blogs|content\/blogs)\/(?!manage$|admin$)[^/]+$/, ACCESS.PUBLIC),
  rule(GET, /^\/(faq|content\/faq)(\/public)?$/, ACCESS.PUBLIC),
  rule(GET, /^\/(company|content\/company)(\/policies\/[^/]+)?$/, ACCESS.PUBLIC),
  rule(GET, /^\/app-config\/(splash|partner-program)$/, ACCESS.PUBLIC),
  rule(ANY, /^\/app-config(\/|$)/, ACCESS.ADMIN),
  rule(GET, /^\/(landing|content\/landing)(\/(home|landing|config))?$/, ACCESS.PUBLIC),
  rule(GET, /^\/search(\/(autocomplete|health))?$/, ACCESS.PUBLIC),
  rule(GET, /^\/memberships\/plans$/, ACCESS.PUBLIC),
  rule(GET, /^\/wallet\/loyalty-rules$/, ACCESS.PUBLIC),
  rule(GET, /^\/offers\/eligible$/, ACCESS.PUBLIC),
  // Website (landing) reads â€” kept public so its current behaviour is unchanged
  rule(GET, /^\/(beauticians|coupons|reviews)\/public$/, ACCESS.PUBLIC),
  rule(GET, /^\/settings\/pincode\/check$/, ACCESS.PUBLIC),

  // â”€â”€ Authenticated self-service routes that sit under otherwise admin-only prefixes
  rule(ANY, /^\/users\/me$/, ACCESS.AUTH),
  rule(GET, /^\/users\/me\/referrals(\/stats)?$/, ACCESS.AUTH),
  rule(GET, /^\/users\/me\/expertise$/, ACCESS.AUTH),
  rule(['POST'], /^\/(blogs|content\/blogs)\/[^/]+\/like$/, ACCESS.AUTH),
  rule(['POST'], /^\/coupons\/validate$/, ACCESS.AUTH),
  rule(GET, /^\/slots\/available$/, ACCESS.AUTH),
  rule(['POST'], /^\/slots\/(hold|release)$/, ACCESS.AUTH),
  rule(ANY, /^\/(beautician-profiles|beauticians|beautician)\/me(\/|$)/, ACCESS.AUTH),
  rule(ANY, /^\/beautician\/(home|wallet)(\/|$)/, ACCESS.AUTH),
  rule(['POST'], /^\/(beautician-profiles|beauticians|beautician)$/, ACCESS.AUTH),
  rule(ANY, /^\/bank-details\/me$/, ACCESS.AUTH),
  rule(GET, /^\/skills(\/|$)/, ACCESS.AUTH),
  rule(['POST'], /^\/(reviews|content\/reviews|support|tickets|content\/support)$/, ACCESS.AUTH),
  rule(GET, /^\/(reviews|content\/reviews)\/mine$/, ACCESS.AUTH),
  rule(['POST'], /^\/(support|tickets|content\/support)\/[A-Za-z0-9_-]{1,64}\/(messages|read)$/, ACCESS.AUTH),
  // Customers may read their own support tickets: support.service scopes every
  // non-staff read to the verified x-user-id. Admin sub-paths stay admin-only.
  rule(
    GET,
    /^\/(support|tickets|content\/support)(\/(?!admin)[A-Za-z0-9_-]{1,64})?$/,
    ACCESS.AUTH,
  ),

  // â”€â”€ Admin: any "admin" path segment (e.g. /admin/promotions, /users/admin/stats, /hrm/admin/...)
  rule(ANY, /(^|\/)admin(\/|$)/, ACCESS.ADMIN),
  rule(ANY, /^\/(roles|permissions|reports|settings|finance|wallets|service-change-requests|referrals|calendar)(\/|$)/, ACCESS.ADMIN),

  // Users: everything except /users/me (includes /users/internal/* â€” internal callers go direct)
  rule(ANY, /^\/users(\/|$)/, ACCESS.ADMIN),
  rule(GET, /^\/(members|customer-profiles)\/user\//, ACCESS.ADMIN),

  // Bookings: admin lists, analytics, operations, calendar, assignment
  rule(GET, /^\/bookings$/, ACCESS.ADMIN),
  // A4: customers book through /bookings/checkout (priced from the server cart); raw create is admin-only.
  rule(['POST'], /^\/bookings$/, ACCESS.ADMIN),
  rule(ANY, /^\/bookings\/(analytics|operations|calendar)(\/|$)/, ACCESS.ADMIN),
  rule(ANY, /^\/bookings\/[^/]+\/(assign|eligible-beauticians)$/, ACCESS.ADMIN),
  // Admin-panel lifecycle actions (no customer reschedule screen exists yet)
  rule(ANY, /^\/bookings\/[^/]+\/(reschedule|complete)$/, ACCESS.ADMIN),
  // Customers browse and hold slots during checkout; managing slots stays admin-only.
  rule(GET, /^\/slots\/available$/, ACCESS.AUTH),
  rule(['POST'], /^\/slots\/(hold|release)$/, ACCESS.AUTH),
  rule(ANY, /^\/slots(\/|$)/, ACCESS.ADMIN),

  // Feed materialisation, notification fan-out
  rule(['POST'], /^\/home\/feed\/refresh$/, ACCESS.ADMIN),
  rule(['POST'], /^\/notifications\/(broadcast|send)$/, ACCESS.ADMIN),

  // Payments & wallets: back-office operations
  rule(GET, /^\/payments(\/kpis)?$/, ACCESS.ADMIN),
  rule(['POST'], /^\/payments$/, ACCESS.ADMIN),
  rule(['POST'], /^\/payments\/[^/]+\/refund$/, ACCESS.ADMIN),
  // Service-to-service refund of a cancelled booking's online payment: internal callers go direct
  rule(ANY, /^\/payments\/internal(\/|$)/, ACCESS.ADMIN),
  rule(['PATCH', 'PUT', 'DELETE'], /^\/payments\/[^/]+$/, ACCESS.ADMIN),
  // Service-to-service wallet debit/refund for bookings: internal callers go direct
  rule(ANY, /^\/(wallet|wallets)\/internal(\/|$)/, ACCESS.ADMIN),
  rule(GET, /^\/wallet(\/kpis)?$/, ACCESS.ADMIN),
  rule(['POST'], /^\/wallet$/, ACCESS.ADMIN),
  rule(['PUT'], /^\/wallet\/loyalty-rules(\/update)?$/, ACCESS.ADMIN),
  rule(['POST'], /^\/wallet\/points\/add$/, ACCESS.ADMIN),
  rule(['POST'], /^\/wallet\/[^/]+\/adjust$/, ACCESS.ADMIN),
  rule(['PATCH', 'PUT', 'DELETE'], /^\/wallet\/[^/]+$/, ACCESS.ADMIN),

  // Membership activation & ledger adjustment must never be customer-callable
  rule(['POST'], /^\/memberships\/(webhook-activate|loyalty-ledger\/adjust)$/, ACCESS.ADMIN),

  // Coupons: management and redemption bookkeeping
  rule(ANY, /^\/coupons(\/|$)/, ACCESS.ADMIN),

  // Content management (all writes) and moderation lists
  rule(WRITE, /^\/(banners|marketing|content|cms|landing|faq|company|blogs)(\/|$)/, ACCESS.ADMIN),
  rule(ANY, /^\/(blogs|content\/blogs)\/manage(\/|$)/, ACCESS.ADMIN),
  rule(ANY, /^\/(reviews|content\/reviews|support|tickets|content\/support)(\/|$)/, ACCESS.ADMIN),
  rule(GET, /^\/(banners|marketing)(\/|$)/, ACCESS.ADMIN),

  // Catalog management
  rule(ANY, /^\/(categories|filters|hygiene-kits)(\/|$)/, ACCESS.ADMIN),
  rule(['POST'], /^\/(services|packages)\/[^/]+\/(approve|reject|restore)$/, ACCESS.ADMIN),
  rule(['PATCH'], /^\/(services|packages)\/([^/]+\/status|reorder)$/, ACCESS.ADMIN),
  rule(['DELETE'], /^\/(services|packages)\/[^/]+$/, ACCESS.ADMIN),
  rule(ANY, /^\/(services|packages)(\/|$)/, ACCESS.CATALOG_EDITOR),
  rule(ANY, /^\/upload(\/|$)/, ACCESS.CATALOG_EDITOR),

  // Beautician back-office (profile by id exposes KYC, bank and address data)
  rule(ANY, /^\/(beautician-profiles|beauticians|beautician|bank-details)(\/|$)/, ACCESS.ADMIN),
  rule(WRITE, /^\/skills(\/|$)/, ACCESS.ADMIN),
];

// Admin routes mounted outside /api/v1 by booking-service
const ROOT_ADMIN_PATTERN = /^\/admin\/(calendar|bookings)(\/|$)/;
const API_PREFIX = '/api/v1';

/**
 * Resolve the access level required for a request.
 * @param {string} method HTTP method
 * @param {string} path   request path without query string
 * @returns {string|null} one of ACCESS, or null when the gateway does not guard the path
 */
export function resolveAccess(method, path) {
  const upperMethod = String(method || 'GET').toUpperCase();
  const cleanPath = String(path || '/').replace(/\/+$/, '') || '/';

  if (ROOT_ADMIN_PATTERN.test(cleanPath)) return ACCESS.ADMIN;
  if (cleanPath !== API_PREFIX && !cleanPath.startsWith(`${API_PREFIX}/`)) return null;

  const relative = cleanPath.slice(API_PREFIX.length) || '/';
  for (const { methods, pattern, access } of RULES) {
    if (methods && !methods.includes(upperMethod)) continue;
    if (pattern.test(relative)) return access;
  }
  return ACCESS.AUTH;
}

function isAllowed(access, role) {
  const normalizedRole = String(role || '').toLowerCase();
  if (access === ACCESS.ADMIN) return ADMIN_ROLES.has(normalizedRole);
  if (access === ACCESS.CATALOG_EDITOR) return CATALOG_EDITOR_ROLES.has(normalizedRole);
  return true;
}

/**
 * Express middleware enforcing RULES. Must run after gatewayIdentityMiddleware.
 */
export function gatewayAccessGuard(req, res, next) {
  if (req.method === 'OPTIONS') return next();

  const access = resolveAccess(req.method, req.path);
  if (access === null || access === ACCESS.PUBLIC) return next();

  if (!req.user) {
    const code = req.authError === 'TOKEN_EXPIRED' ? ErrorCodes.TOKEN_EXPIRED
      : req.authError === 'TOKEN_INVALID' ? ErrorCodes.TOKEN_INVALID
        : ErrorCodes.UNAUTHORIZED;
    return ApiResponse.error(res, 'Authentication required', HttpStatus.UNAUTHORIZED, code, null, req.requestId);
  }

  if (!isAllowed(access, req.user.role)) {
    return ApiResponse.error(res, 'You do not have permission to access this resource', HttpStatus.FORBIDDEN, ErrorCodes.FORBIDDEN, null, req.requestId);
  }

  return next();
}
