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
  image: vi.fn(),
  get: vi.fn(),
}));
vi.mock('../auth/better-auth', () => ({ createAuth: vi.fn() }));
vi.mock('../auth/routes', () => ({
  requirePermission: mocks.permission,
  roleFor: mocks.role,
  requireRecentAuth: vi.fn(),
}));
vi.mock('../access/repository', () => ({
  courseResourceBySlug: vi.fn(async () => ({ id: 'course' })),
  resolveCourseAccess: mocks.access,
}));
vi.mock('../course/repository', () => ({ getPublishedCourse: mocks.course }));
vi.mock('./repository', async (original) => ({
  ...(await original<typeof MediaRepository>()),
  findLessonImage: mocks.image,
}));

function app() {
  const result = new Hono<AppEnvironment>();
  result.onError((error, context) =>
    context.json({ error: error.message }, error instanceof AppError ? error.status : 500),
  );
  registerMediaRoutes(result);
  return result;
}
const bindings = {
  MEDIA_MASTER: {},
  MEDIA_MASTER_BUCKET: 'master',
  MEDIA_DELIVERY: { get: mocks.get },
  MEDIA_DELIVERY_BUCKET: 'delivery',
  R2_ACCOUNT_ID: 'test-account',
  R2_ACCESS_KEY_ID: 'test-key',
  R2_SECRET_ACCESS_KEY: 'test-secret',
} as unknown as Bindings;
const path = '/api/learning/courses/example/lessons/lesson/images/image';

describe('private lesson images', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permission.mockResolvedValue({ user: { id: 'student' } });
    mocks.role.mockReturnValue('student');
    mocks.access.mockResolvedValue({ allowed: true });
    mocks.course.mockResolvedValue({
      thumbnailMediaId: 'course-cover',
      modules: [
        {
          lessons: [
            { id: 'lesson', content: [{ type: 'image', mediaId: 'image', alt: 'Support QR' }] },
          ],
        },
      ],
    });
    mocks.image.mockResolvedValue({
      bucket: 'delivery',
      key: 'private-image',
      contentType: 'image/jpeg',
    });
    mocks.get.mockImplementation(async () => ({ body: new Response('image-bytes').body }));
  });
  it('serves only an authorized published lesson image without caching or sniffing', async () => {
    const response = await app().request(path, {}, bindings);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('image-bytes');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });
  it('does not fetch media for a logged-out session', async () => {
    mocks.permission.mockRejectedValue(
      new AppError('AUTH_REQUIRED', 'Login required', 401, 'authorization'),
    );
    expect((await app().request(path, {}, bindings)).status).toBe(401);
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it('does not fetch media after access is revoked or blocked', async () => {
    mocks.access.mockResolvedValue({ allowed: false, reason: 'NO_VALID_ENTITLEMENT' });
    expect((await app().request(path, {}, bindings)).status).toBe(403);
    expect(mocks.course).not.toHaveBeenCalled();
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it('rejects an arbitrary Media ID or unpublished lesson', async () => {
    expect(
      (await app().request(path.replace('/images/image', '/images/other'), {}, bindings)).status,
    ).toBe(404);
    expect(
      (await app().request(path.replace('/lessons/lesson', '/lessons/draft'), {}, bindings)).status,
    ).toBe(404);
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it('does not let an administrator bypass the student resolver', async () => {
    mocks.role.mockReturnValue('superadmin');
    expect((await app().request(path, {}, bindings)).status).toBe(403);
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it('requires the explicit preview permission for draft images', async () => {
    const response = await app().request('/api/admin/media/image/image-preview', {}, bindings);
    expect(response.status).toBe(200);
    expect(mocks.permission.mock.calls[0]?.[2]).toBe('course:preview');
  });
  it('serves images from the bound bucket without R2 API keys (local development)', async () => {
    const local = {
      MEDIA_MASTER: {},
      MEDIA_MASTER_BUCKET: 'master',
      MEDIA_DELIVERY: { get: mocks.get },
      MEDIA_DELIVERY_BUCKET: 'delivery',
    } as unknown as Bindings;
    const response = await app().request('/api/learning/courses/example/thumbnail', {}, local);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('image-bytes');
  });
  it('refuses an image stored in a bucket the deployment does not name', async () => {
    mocks.image.mockResolvedValue({ bucket: 'someone-else', key: 'x', contentType: 'image/jpeg' });
    expect((await app().request(path, {}, bindings)).status).toBe(500);
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it('fails closed when the private object is missing', async () => {
    mocks.get.mockResolvedValue(null);
    expect((await app().request(path, {}, bindings)).status).toBe(404);
  });

  it('serves only the published cover chosen by the authorized course snapshot', async () => {
    const response = await app().request('/api/learning/courses/example/thumbnail', {}, bindings);
    expect(response.status).toBe(200);
    expect(mocks.image).toHaveBeenCalledTimes(1);
    expect(mocks.image.mock.calls[0]?.[1]).toBe('course-cover');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });
  it('rejects logged-out cover requests before reading storage', async () => {
    mocks.permission.mockRejectedValue(
      new AppError('AUTH_REQUIRED', 'Login required', 401, 'authorization'),
    );
    expect(
      (await app().request('/api/learning/courses/example/thumbnail', {}, bindings)).status,
    ).toBe(401);
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it('rejects revoked course cover access before loading the snapshot or storage', async () => {
    mocks.access.mockResolvedValue({ allowed: false, reason: 'NO_VALID_ENTITLEMENT' });
    expect(
      (await app().request('/api/learning/courses/example/thumbnail', {}, bindings)).status,
    ).toBe(403);
    expect(mocks.course).not.toHaveBeenCalled();
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it('does not use administrative permissions to bypass student cover access', async () => {
    mocks.role.mockReturnValue('super_admin');
    expect(
      (await app().request('/api/learning/courses/example/thumbnail', {}, bindings)).status,
    ).toBe(403);
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it('fails closed when the published course has no cover', async () => {
    mocks.course.mockResolvedValue({ thumbnailMediaId: null });
    expect(
      (await app().request('/api/learning/courses/example/thumbnail', {}, bindings)).status,
    ).toBe(404);
    expect(mocks.image).not.toHaveBeenCalled();
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it('cannot fetch arbitrary image IDs supplied as query parameters', async () => {
    await app().request('/api/learning/courses/example/thumbnail?mediaId=other', {}, bindings);
    expect(mocks.image).toHaveBeenCalledTimes(1);
    expect(mocks.image.mock.calls[0]?.[1]).toBe('course-cover');
  });
});
