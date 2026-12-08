import type { MiddlewareHandler } from 'hono';

import { AppError } from './errors';
import type { AppEnvironment } from './types';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// Better Auth validates origins itself; integrations are HMAC-signed server-to-server calls;
// the testing adapter is staging-only and key-protected.
const EXEMPT_PREFIXES = ['/api/auth/', '/api/integrations/', '/api/testing/'];

/**
 * Rejects state-changing browser requests that do not come from this site.
 *
 * Deliberately lenient so existing learners are never blocked: a request is denied only when it
 * carries a foreign Origin, or has no Origin but the browser marks it cross-site/same-site.
 * Requests from this site, and non-browser clients without Fetch Metadata, pass unchanged.
 */
export const requireSameSiteMutations: MiddlewareHandler<AppEnvironment> = async (
  context,
  next,
) => {
  if (SAFE_METHODS.has(context.req.method)) return next();
  const url = new URL(context.req.url);
  if (EXEMPT_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return next();

  const origin = context.req.header('Origin');
  const allowed = new Set([context.get('config').publicAppUrl.origin, url.origin]);
  const foreign = origin
    ? !allowed.has(origin)
    : ['cross-site', 'same-site'].includes(context.req.header('Sec-Fetch-Site') ?? '');

  if (foreign) {
    throw new AppError('ORIGIN_DENIED', 'ต้องส่งคำขอจากเว็บไซต์นี้', 403, 'authorization');
  }
  return next();
};
