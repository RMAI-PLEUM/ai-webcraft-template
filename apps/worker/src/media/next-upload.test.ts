import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { communicationTestDatabase } from '../communication/test-database';
import { AppError } from '../errors';
import type { AppEnvironment, Bindings } from '../types';
import { registerMediaRoutes } from './domain-routes';
import { NEXT_UPLOAD_PART_BYTES, nextBoundUploads } from './next-upload';
import { createMediaVersion } from './repository';

const auth = vi.hoisted(() => ({ permission: vi.fn(), recent: vi.fn() }));
vi.mock('../auth/better-auth', () => ({ createAuth: vi.fn() }));
vi.mock('../auth/routes', () => ({
  requirePermission: auth.permission,
  requireRecentAuth: auth.recent,
  roleFor: vi.fn(),
}));
const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => {
  fixtures.splice(0).forEach((f) => f.sqlite.close());
  vi.clearAllMocks();
});

async function fixture(size = 4) {
  const f = communicationTestDatabase();
  fixtures.push(f);
  const now = new Date().toISOString();
  for (const id of ['owner', 'other'])
    f.sqlite
      .prepare(
        `INSERT INTO "user"
    (id,name,email,emailVerified,createdAt,updatedAt,role) VALUES (?,?,?,1,?,?,'super_admin')`,
      )
      .run(id, id, `${id}@example.test`, now, now);
  auth.permission.mockResolvedValue({ user: { id: 'owner' } });
  const stored = new Map<string, Uint8Array>();
  const parts = new Map<number, Uint8Array>();
  let uploadKey = '';
  const multipart = {
    uploadPart: vi.fn(async (part: number, bytes: Uint8Array) => {
      parts.set(part, bytes);
      return { partNumber: part, etag: `part-${part}` };
    }),
    complete: vi.fn(async () => {
      const data = new Uint8Array(size);
      let offset = 0;
      for (const [, bytes] of [...parts].sort(([a], [b]) => a - b)) {
        data.set(bytes, offset);
        offset += bytes.length;
      }
      stored.set(uploadKey, data);
      return { etag: 'complete' };
    }),
    abort: vi.fn(),
  };
  const bucket = {
    put: vi.fn(async (key: string, bytes: Uint8Array) => {
      stored.set(key, bytes);
      return { etag: 'direct' };
    }),
    head: vi.fn(async (key: string) =>
      stored.has(key)
        ? {
            size: stored.get(key)!.length,
            etag: 'complete',
            httpMetadata: { contentType: 'video/mp4' },
          }
        : null,
    ),
    createMultipartUpload: vi.fn(async (key: string) => {
      uploadKey = key;
      return { uploadId: 'fixture-upload' };
    }),
    resumeMultipartUpload: vi.fn(() => multipart),
  };
  const env = {
    APP_ENV: 'staging',
    PUBLIC_APP_URL: 'https://staging.example.com',
    RESOURCE_NAMESPACE: 'course-shop-staging',
    DB: f.database,
    MEDIA_MASTER_BUCKET: 'course-shop-staging-media-master',
    MEDIA_DELIVERY_BUCKET: 'course-shop-staging-media-delivery',
    MEDIA_FILES_BUCKET: 'course-shop-staging-media-files',
    MEDIA_MASTER: bucket,
    MEDIA_DELIVERY: bucket,
    MEDIA_FILES: bucket,
    R2_ACCOUNT_ID: 'fixture-account',
    R2_ACCESS_KEY_ID: 'fixture-read-only',
    R2_SECRET_ACCESS_KEY: 'fixture-not-a-real-secret',
  } as unknown as Bindings;
  const created = await createMediaVersion(f.database, {
    actorUserId: 'owner',
    displayName: 'Next upload fixture',
    mediaType: 'VIDEO',
    originalFilename: 'fixture.mp4',
    requestId: 'fixture',
    resumeCompatible: false,
    objects: [
      { bucket: env.MEDIA_MASTER_BUCKET!, contentType: 'video/mp4', purpose: 'MASTER' },
      { bucket: env.MEDIA_DELIVERY_BUCKET!, contentType: 'video/mp4', purpose: 'DELIVERY' },
    ],
  });
  const app = new Hono<AppEnvironment>();
  app.use('*', async (c, next) => {
    c.set('requestId', 'fixture');
    await next();
  });
  app.onError((e, c) => c.json({ error: e.message }, e instanceof AppError ? e.status : 500));
  registerMediaRoutes(app);
  const json = (path: string, body: unknown, origin = env.PUBLIC_APP_URL) =>
    app.request(
      path,
      {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      env,
    );
  const initialize = async () => {
    const response = await json(
      `/api/admin/media/objects/${created.objects.find((o) => o.purpose === 'DELIVERY')!.id}/uploads`,
      { expectedSizeBytes: size, uploadType: 'DIRECT' },
    );
    expect(response.status).toBe(201);
    return (await response.json()) as { uploadSessionId: string; url?: string; uploadType: string };
  };
  const put = (path: string, body: Uint8Array, headers: Record<string, string> = {}) =>
    app.request(
      path,
      {
        method: 'PUT',
        headers: { Origin: env.PUBLIC_APP_URL, 'Content-Type': 'video/mp4', ...headers },
        body: body as BodyInit,
      },
      env,
    );
  return { ...f, app, env, bucket, multipart, created, json, initialize, put };
}

describe('bound upload transport', () => {
  it('uploads small objects and completes the durable session without S3 write credentials', async () => {
    const f = await fixture();
    const grant = await f.initialize();
    expect(grant.url).toMatch(/^\/api\/admin\/media\/uploads\/.+\/bytes$/);
    const response = await f.put(grant.url!, new Uint8Array([1, 2, 3, 4]));
    expect(response.status).toBe(204);
    expect(response.headers.get('etag')).toBe('"direct"');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(auth.permission).toHaveBeenCalledWith(expect.anything(), undefined, 'media:manage');
    const complete = await f.json(`/api/admin/media/uploads/${grant.uploadSessionId}/complete`, {
      parts: [],
      metadata: { width: 640, height: 360, durationSeconds: 2 },
    });
    expect(complete.status).toBe(200);
    expect(f.sqlite.prepare('SELECT status FROM media_upload_session').get()).toMatchObject({
      status: 'COMPLETED',
    });
    expect((await f.put(grant.url!, new Uint8Array(4))).status).toBe(409);
    expect(f.bucket.put).toHaveBeenCalledTimes(1);
  });
  it('automatically chunks large delivery files and validates every part', async () => {
    const f = await fixture(NEXT_UPLOAD_PART_BYTES + 3);
    const grant = await f.initialize();
    expect(grant.uploadType).toBe('MULTIPART');
    expect(grant.url).toBeUndefined();
    const parts = [];
    for (const partNumber of [1, 2]) {
      const response = await f.json(`/api/admin/media/uploads/${grant.uploadSessionId}/parts`, {
        partNumber,
      });
      expect(response.status).toBe(200);
      const part = (await response.json()) as { url: string };
      const bytes = partNumber === 1 ? NEXT_UPLOAD_PART_BYTES : 3;
      expect((await f.put(part.url, new Uint8Array(bytes))).status).toBe(204);
      parts.push({ partNumber, sizeBytes: bytes, etag: `part-${partNumber}` });
    }
    expect(
      (await f.json(`/api/admin/media/uploads/${grant.uploadSessionId}/parts`, { partNumber: 3 }))
        .status,
    ).toBe(409);
    expect(
      (await f.put(`/api/admin/media/uploads/${grant.uploadSessionId}/bytes/3`, new Uint8Array(3)))
        .status,
    ).toBe(400);
    expect(
      (
        await f.json(`/api/admin/media/uploads/${grant.uploadSessionId}/complete`, {
          parts,
          metadata: { width: 640, height: 360, durationSeconds: 2 },
        })
      ).status,
    ).toBe(200);
    expect(f.multipart.uploadPart).toHaveBeenCalledTimes(2);
    expect(f.multipart.complete).toHaveBeenCalledTimes(1);
    expect(f.bucket.put).not.toHaveBeenCalled();
  });
  it('denies unauthorized roles, foreign origins, other owners and expired sessions before storage writes', async () => {
    const f = await fixture();
    const grant = await f.initialize();
    for (const status of [401, 403] as const) {
      auth.permission.mockRejectedValueOnce(
        new AppError('DENIED', 'Denied', status, 'authorization'),
      );
      expect((await f.put(grant.url!, new Uint8Array(4))).status).toBe(status);
    }
    expect(
      (await f.put(grant.url!, new Uint8Array(4), { Origin: 'https://untrusted.example' })).status,
    ).toBe(403);
    auth.permission.mockResolvedValueOnce({ user: { id: 'other' } });
    expect((await f.put(grant.url!, new Uint8Array(4))).status).toBe(404);
    f.sqlite.prepare("UPDATE media_upload_session SET expires_at='2020-01-01T00:00:00.000Z'").run();
    expect((await f.put(grant.url!, new Uint8Array(4))).status).toBe(409);
    expect(f.bucket.put).not.toHaveBeenCalled();
    expect(f.multipart.uploadPart).not.toHaveBeenCalled();
  });
  it('rejects oversized, truncated and wrongly typed bytes without completing a session', async () => {
    const f = await fixture();
    const grant = await f.initialize();
    expect((await f.put(grant.url!, new Uint8Array(5))).status).toBe(400);
    expect((await f.put(grant.url!, new Uint8Array(3))).status).toBe(400);
    expect(
      (await f.put(grant.url!, new Uint8Array(4), { 'Content-Type': 'text/html' })).status,
    ).toBe(400);
    expect((await f.put(grant.url!, new Uint8Array(4), { 'Content-Length': '99999' })).status).toBe(
      400,
    );
    expect(f.bucket.put).not.toHaveBeenCalled();
  });
  it('uses bound uploads only when all three media buckets are bound', async () => {
    const f = await fixture();
    const grant = await f.initialize();
    for (const key of ['MEDIA_MASTER', 'MEDIA_DELIVERY', 'MEDIA_FILES'] as const) {
      const env = { ...f.env, [key]: undefined };
      expect(nextBoundUploads(env)).toBe(false);
      expect((await f.app.request(grant.url!, { method: 'PUT' }, env)).status).toBe(404);
    }
    expect(f.bucket.put).not.toHaveBeenCalled();
  });
  it('falls back to signed S3 uploads when the buckets are not bound', async () => {
    const f = await fixture();
    delete f.env.MEDIA_FILES;
    const grant = await f.initialize();
    expect(new URL(grant.url!).hostname).toContain('r2.cloudflarestorage.com');
    expect(grant.uploadType).toBeUndefined();
    expect(f.bucket.put).not.toHaveBeenCalled();
  });
});
