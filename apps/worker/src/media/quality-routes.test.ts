import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '../errors';
import type { AppEnvironment, Bindings } from '../types';
import { registerMediaRoutes } from './domain-routes';
import type * as MediaRepository from './repository';

const mocks = vi.hoisted(() => ({
  permission: vi.fn(),
  role: vi.fn(),
  access: vi.fn(),
  course: vi.fn(),
  video: vi.fn(),
  qualities: vi.fn(),
  attach: vi.fn(),
  sign: vi.fn(),
  metric: vi.fn(),
}));
vi.mock('../auth/better-auth', () => ({ createAuth: vi.fn() }));
vi.mock('../auth/routes', () => ({
  requirePermission: mocks.permission,
  requireRecentAuth: vi.fn(),
  roleFor: mocks.role,
}));
vi.mock('../access/repository', () => ({
  courseResourceBySlug: vi.fn(async () => ({ id: 'course' })),
  resolveCourseAccess: mocks.access,
}));
vi.mock('../course/repository', () => ({ getPublishedCourse: mocks.course }));
vi.mock('./repository', async (original) => ({
  ...(await original<typeof MediaRepository>()),
  findPlayableVideo: mocks.video,
  recordMediaMetric: mocks.metric,
}));
vi.mock('./quality', () => ({
  playableVideoQualities: mocks.qualities,
  attachVideoQuality: mocks.attach,
  listAttachedVideoQualities: vi.fn(),
  detachVideoQuality: vi.fn(),
}));
vi.mock('./signing', () => ({
  presignR2Object: mocks.sign,
  normalizeR2Etag: vi.fn(),
}));

function app() {
  const result = new Hono<AppEnvironment>();
  result.use('*', async (context, next) => {
    context.set('logger', { info: vi.fn() } as never);
    await next();
  });
  result.onError((error, context) =>
    context.json({ error: error.message }, error instanceof AppError ? error.status : 500),
  );
  registerMediaRoutes(result);
  return result;
}
const bindings = {
  DB: {},
  MEDIA_MASTER: {},
  MEDIA_MASTER_BUCKET: 'master',
  MEDIA_DELIVERY: {},
  MEDIA_DELIVERY_BUCKET: 'delivery',
  R2_ACCOUNT_ID: 'account',
  R2_ACCESS_KEY_ID: 'key',
  R2_SECRET_ACCESS_KEY: 'secret',
} as unknown as Bindings;
const path = '/api/learning/courses/sample-course/lessons/lesson/video-playback';

describe('private multi-quality playback boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permission.mockResolvedValue({ user: { id: 'student' } });
    mocks.role.mockReturnValue('student');
    mocks.access.mockResolvedValue({ allowed: true });
    mocks.course.mockResolvedValue({
      modules: [{ lessons: [{ id: 'lesson', videoMediaId: 'primary' }] }],
    });
    mocks.video.mockResolvedValue({
      bucket: 'delivery',
      key: 'primary.mp4',
      sizeBytes: 1000,
      mediaId: 'primary',
      versionId: 'version',
    });
    mocks.qualities.mockResolvedValue([
      {
        bucket: 'delivery',
        height: 480,
        key: 'small.mp4',
        sizeBytes: 500,
        versionId: 'small-version',
      },
      {
        bucket: 'delivery',
        height: 1080,
        key: 'primary.mp4',
        sizeBytes: 1000,
        versionId: 'version',
      },
    ]);
    mocks.sign.mockImplementation(
      async ({ key }: { key: string }) => `https://signed.example/${key}`,
    );
  });

  it('signs only reviewed lesson variants after the course entitlement check', async () => {
    const response = await app().request(path, {}, bindings);
    expect(response.status).toBe(200);
    const grant = (await response.json()) as {
      mediaVersionId: string;
      qualities: Array<{ height: number; url: string }>;
    };
    expect(grant.mediaVersionId).toBe('version');
    expect(grant.qualities.map((item) => item.height)).toEqual([480, 1080]);
    expect(grant.qualities[0]?.url).toBe('https://signed.example/small.mp4');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.qualities).toHaveBeenCalledWith(bindings.DB, 'primary');
  });

  it('returns no signed URL to anonymous, non-student or unentitled callers', async () => {
    mocks.permission.mockRejectedValueOnce(
      new AppError('AUTH_REQUIRED', 'Login required', 401, 'authorization'),
    );
    expect((await app().request(path, {}, bindings)).status).toBe(401);
    mocks.role.mockReturnValueOnce('admin');
    expect((await app().request(path, {}, bindings)).status).toBe(403);
    mocks.access.mockResolvedValueOnce({ allowed: false, reason: 'NO_ENTITLEMENT' });
    expect((await app().request(path, {}, bindings)).status).toBe(403);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('does not accept a client-supplied variant or unpublished lesson', async () => {
    expect(
      (await app().request(path.replace('/lessons/lesson/', '/lessons/other/'), {}, bindings))
        .status,
    ).toBe(404);
    await app().request(`${path}?mediaId=arbitrary`, {}, bindings);
    expect(mocks.qualities).toHaveBeenCalledWith(bindings.DB, 'primary');
  });

  it('requires media management before linking a rendition', async () => {
    mocks.permission.mockRejectedValue(
      new AppError('FORBIDDEN', 'Forbidden', 403, 'authorization'),
    );
    const response = await app().request(
      '/api/admin/media/primary/qualities',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ renditionMediaId: '00000000-0000-4000-8000-000000000000' }),
      },
      bindings,
    );
    expect(response.status).toBe(403);
    expect(mocks.attach).not.toHaveBeenCalled();
  });
});
