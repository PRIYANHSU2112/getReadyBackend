import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';

export const IDENTITY_HEADERS = ['x-user-id', 'x-user-role', 'x-user-email', 'x-user-phone'];

/**
 * Gateway identity resolver.
 *
 * Downstream services trust the x-user-* headers, so the gateway is the only
 * place allowed to set them:
 * - Any x-user-* header sent by the client is always removed (prevents identity spoofing).
 * - They are set again only from a verified access token.
 * - Refresh tokens are not accepted as access tokens.
 *
 * Invalid tokens do not fail the request here; `req.authError` records why so that
 * the access guard can reject protected routes while public routes stay reachable.
 */
export function gatewayIdentityMiddleware(req, _res, next) {
  for (const header of IDENTITY_HEADERS) {
    delete req.headers[header];
  }
  req.user = null;
  req.authError = null;

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next();
  }

  const token = authHeader.slice(7).trim();
  try {
    const decoded = jwt.verify(token, config.jwt.secret);
    const userId = decoded.sub || decoded.id;
    if (decoded.tokenType === 'refresh' || !userId) {
      req.authError = 'TOKEN_INVALID';
      return next();
    }

    req.user = {
      id: String(userId),
      role: decoded.role || '',
      email: decoded.email || '',
      phone: decoded.phone || '',
    };
    req.headers['x-user-id'] = req.user.id;
    req.headers['x-user-role'] = req.user.role;
    req.headers['x-user-email'] = req.user.email;
    req.headers['x-user-phone'] = req.user.phone;
  } catch (err) {
    req.authError = err?.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID';
  }
  return next();
}
