import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors';
import type { AppEnvironment, Bindings } from '../types';
import { registerMediaRoutes } from './domain-routes';
import { localObjectUrl, parseByteRange, verifyLocalObjectUrl } from './local-delivery';

vi.mock('../auth/better-auth', () => ({ createAuth: vi.fn() }));

const secret = { BETTER_AUTH_SECRET: 'local-test-secret' };
const bytes = new TextEncoder().encode('0123456789');

function bucket() {
  return {
    head: vi.fn(async (key: string) =>
      key === 'clip.mp4'
        ? { size: bytes.length, httpMetadata: { contentType: 'video/mp4' } }
        : null,
    ),
    get: vi.fn(async (_key: string, options?: { range?: { offset: number; length: number } }) => {
      const range = options?.range ?? { offset: 0, length: bytes.length };
      return { body: new Response(bytes.slice(range.offset, range.offset + range.length)).body };
    }),
  };
}

function app() {
  const result = new Hono<AppEnvironment>();
  result.onError((error, context) =>
    context.json({ error: error.message }, error instanceof AppError ? error.status : 500),
  );
  registerMediaRoutes(result);
  return result;
}

function bindings(env: string, delivery = bucket()) {
  return {
    ...secret,
    APP_ENV: env,
    MEDIA_DELIVERY: delivery,
    MEDIA_DELIVERY_BUCKET: 'delivery',
  } as unknown as Bindings;
}

describe('local media links', () => {
  it('verifies its own signature and rejects a changed key or an expired link', async () => {
    const now = Date.UTC(2026, 0, 1);
    const url = await localObjectUrl(
      secret,
      { bucket: 'delivery', key: 'clip.mp4', expiresInSeconds: 60 },
      now,
    );
    const parsed = new URL(url, 'http://localhost');
    expect(await verifyLocalObjectUrl(secret, parsed, now)).toEqual({
      bucket: 'delivery',
      key: 'clip.mp4',
      filename: '',
    });
    const changed = new URL(parsed);
    changed.searchParams.set('key', 'other.mp4');
    expect(await verifyLocalObjectUrl(secret, changed, now)).toBeNull();
    expect(await verifyLocalObjectUrl(secret, parsed, now + 61_000)).toBeNull();
    expect(await verifyLocalObjectUrl({ BETTER_AUTH_SECRET: 'other' }, parsed, now)).toBeNull();
  });

  it('reads byte ranges the way a video element asks for them', () => {
    expect(parseByteRange('bytes=0-', 10)).toEqual({ offset: 0, length: 10 });
    expect(parseByteRange('bytes=2-5', 10)).toEqual({ offset: 2, length: 4 });
    expect(parseByteRange('bytes=-3', 10)).toEqual({ offset: 7, length: 3 });
    expect(parseByteRange('bytes=12-', 10)).toBeNull();
    expect(parseByteRange(null, 10)).toBeNull();
  });

  it('serves a signed object with ranges on the local worker only', async () => {
    const url = await localObjectUrl(secret, {
      bucket: 'delivery',
      key: 'clip.mp4',
      expiresInSeconds: 60,
    });
    const partial = await app().request(
      url,
      { headers: { range: 'bytes=2-5' } },
      bindings('local'),
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(await partial.text()).toBe('2345');

    const whole = await app().request(url, {}, bindings('local'));
    expect(whole.status).toBe(200);
    expect(whole.headers.get('cache-control')).toBe('private, no-store');

    expect((await app().request(url, {}, bindings('production'))).status).toBe(404);
    expect((await app().request(url, {}, bindings('staging'))).status).toBe(404);
    const forged = url.replace(/signature=[0-9a-f]+/, `signature=${'0'.repeat(64)}`);
    expect((await app().request(forged, {}, bindings('local'))).status).toBe(403);
  });

  it('never serves a bucket that is not bound to the worker', async () => {
    const url = await localObjectUrl(secret, {
      bucket: 'someone-elses-bucket',
      key: 'clip.mp4',
      expiresInSeconds: 60,
    });
    expect((await app().request(url, {}, bindings('local'))).status).toBe(500);
  });
});
