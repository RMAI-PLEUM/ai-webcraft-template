import type { MiddlewareHandler } from 'hono';

import { AppError } from '../errors';
import type { AppEnvironment, Bindings } from '../types';

/**
 * The public read-only demo (APP_ENV=demo). Every visitor browses as the sample student
 * (`/api/auth/shop/demo-session`), nothing they do is saved, and only this site may frame it.
 */
export const DEMO_READ_ONLY_CODE = 'DEMO_READ_ONLY';
export const DEMO_READ_ONLY_MESSAGE = 'เว็บตัวอย่าง ปิดการบันทึก';

export function demoMode(env: Pick<Bindings, 'APP_ENV'>): boolean {
  return env.APP_ENV === 'demo';
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The only POSTs the demo accepts: the automatic sign-in, the simulated checkout (no order or
 * payment) and opening a lesson (answered without saving, so its video can play).
 */
export function demoWriteAllowed(method: string, path: string): boolean {
  if (READS.has(method)) return true;
  if (method !== 'POST') return false;
  return (
    path === '/api/auth/shop/demo-session' ||
    /^\/api\/public\/courses\/[^/]+\/checkout$/.test(path) ||
    /^\/api\/learning\/courses\/[^/]+\/lessons\/[^/]+\/progress\/start$/.test(path)
  );
}

/** Refuses every other write in the demo with a friendly Thai message. */
export const demoReadOnly: MiddlewareHandler<AppEnvironment> = async (context, next) => {
  if (demoMode(context.env) && !demoWriteAllowed(context.req.method, context.req.path)) {
    throw new AppError(DEMO_READ_ONLY_CODE, DEMO_READ_ONLY_MESSAGE, 403, 'authorization');
  }
  await next();
};

/** Same-origin framing only, and never indexed by search engines. */
export function withDemoHeaders(response: Response): Response {
  const framed = new Response(response.body, response);
  framed.headers.set('Content-Security-Policy', "frame-ancestors 'self'");
  framed.headers.set('X-Frame-Options', 'SAMEORIGIN');
  framed.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return framed;
}
