import { afterEach, describe, expect, it } from 'vitest';
import { parseRuntimeConfig } from '@lms/config';
import { app } from '../app';
import { createActivation, createAuth, initializeProvisionedAccount } from '../auth/better-auth';
import { communicationTestDatabase } from '../communication/test-database';
import type { Bindings } from '../types';

const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.sqlite.close()));
async function fixture() {
  const db = communicationTestDatabase();
  fixtures.push(db);
  const env: Bindings = {
    APP_ENV: 'local',
    APP_NAME: 'Next integration fixture',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    BETTER_AUTH_SECRET: 'local-only-next-editor-fixture-secret',
    DB: db.database,
    DEV_PROVISION_KEY: 'local-only-next-editor-fixture-key',
    LOG_LEVEL: 'error',
    PUBLIC_APP_URL: 'http://localhost:5173',
    RESOURCE_NAMESPACE: 'course-shop-local',
    TURNSTILE_MODE: 'test',
    TURNSTILE_SECRET_KEY: 'fixture-only-key',
  };
  const auth = createAuth(db.database, parseRuntimeConfig(env));
  const request = (
    path: string,
    method = 'GET',
    payload?: unknown,
    cookie = '',
    origin = 'http://localhost:5173',
  ) =>
    app.request(
      `http://localhost:5173${path}`,
      {
        method,
        headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      },
      env,
    );
  async function user(email: string, role: 'student' | 'admin' | 'super_admin') {
    const { user } = await auth.api.createUser({ body: { email, name: 'Local fixture', role } });
    await initializeProvisionedAccount(db.database, {
      userId: user.id,
      displayName: 'Local fixture',
    });
    const token = await createActivation(db.database, parseRuntimeConfig(env), user);
    const activated = await request('/api/auth/shop/activate', 'POST', {
      token,
      password: 'fixture-password',
    });
    expect(activated.status).toBe(200);
    return {
      id: user.id,
      cookie: activated.headers
        .getSetCookie()
        .map((part) => part.split(';')[0])
        .join('; '),
    };
  }
  const owner = await user('next-owner@example.test', 'super_admin'),
    admin = await user('next-admin@example.test', 'admin'),
    student = await user('next-student@example.test', 'student');
  const id = crypto.randomUUID(),
    moduleId = crypto.randomUUID();
  const input = {
    revision: null,
    course: {
      id,
      slug: 'next-fixture',
      title: 'Local course',
      subtitle: null,
      description: 'Public description',
      thumbnailMediaId: null,
      visibility: 'LISTED',
      modules: [
        {
          id: moduleId,
          title: 'Module',
          description: '',
          lessons: [
            {
              id: crypto.randomUUID(),
              moduleId,
              slug: 'lesson',
              title: 'Lesson',
              summary: '',
              content: [{ type: 'paragraph', text: 'PRIVATE_LESSON_BODY' }],
              requiredForCompletion: true,
              videoMediaId: null,
            },
          ],
        },
      ],
    },
    pageContent: {
      benefits: [{ id: 'one', title: 'Public benefit', description: 'Public details' }],
      audience: [],
      notFor: [],
      faq: [],
    },
  };
  return {
    db,
    env,
    request,
    owner,
    admin,
    student,
    id,
    input,
    path: `/api/admin/next/courses/${id}/editor`,
  };
}
describe('Next connected routes preserve the existing authorization boundary', () => {
  it('is off by default and rejects anonymous, students and cross-origin writes', async () => {
    const f = await fixture();
    expect((await f.request(f.path)).status).toBe(401);
    expect((await f.request(f.path, 'GET', undefined, f.student.cookie)).status).toBe(403);
    expect(
      (await f.request(f.path, 'PUT', f.input, f.admin.cookie, 'https://elsewhere.example')).status,
    ).toBe(403);
    expect(f.db.sqlite.prepare('SELECT COUNT(*) n FROM course').get()?.n).toBe(0);
  });
  it('saves and publishes through real endpoints, with no public draft/private lesson leakage', async () => {
    const f = await fixture();
    const saved = await f.request(f.path, 'PUT', f.input, f.admin.cookie);
    expect(saved.status).toBe(200);
    const receipt = (await saved.json()) as { revision: number };
    expect((await f.request('/api/public/courses/next-fixture/page')).status).toBe(404);
    const publish = await f.request(
      `/api/admin/next/courses/${f.id}/publish`,
      'POST',
      {
        revision: receipt.revision,
        typedConfirmation: 'PUBLISH COURSE',
        reason: 'Reviewed fixture content.',
      },
      f.admin.cookie,
    );
    expect(publish.status).toBe(200);
    const publicPage = await f.request('/api/public/courses/next-fixture/page');
    expect(publicPage.status).toBe(200);
    const body = await publicPage.text();
    expect(body).toContain('Public benefit');
    expect(body).not.toContain('PRIVATE_LESSON_BODY');
    expect(body).not.toContain('videoMediaId');
    expect((await f.request('/api/learning/courses/next-fixture/page')).status).toBe(401);
    expect(
      (
        await f.request(
          '/api/learning/courses/next-fixture/page',
          'GET',
          undefined,
          f.student.cookie,
        )
      ).status,
    ).toBe(403);
    expect((await f.request(f.path, 'PUT', f.input, f.admin.cookie)).status).toBe(409);
  });
  it('keeps member data admin-only and tier labels separate from entitlement', async () => {
    const f = await fixture(),
      path = `/api/admin/next/members/${f.student.id}`;
    expect(
      (await f.request('/api/admin/next/members', 'GET', undefined, f.student.cookie)).status,
    ).toBe(403);
    const directory = await f.request('/api/admin/next/members', 'GET', undefined, f.admin.cookie);
    const listing = (await directory.json()) as { total: number; members: { role: string }[] };
    expect(listing.total).toBe(3);
    expect(listing.members.map((m) => m.role).sort()).toEqual(['admin', 'student', 'super_admin']);
    expect(
      (await f.request('/api/admin/next/members?page=0', 'GET', undefined, f.admin.cookie)).status,
    ).toBe(400);
    expect((await f.request(path)).status).toBe(401);
    expect((await f.request(path, 'GET', undefined, f.student.cookie)).status).toBe(403);
    expect(
      (await f.request(`${path}/tier`, 'PATCH', { tier: 'Founding member' }, f.admin.cookie))
        .status,
    ).toBe(200);
    const detail = await f.request(path, 'GET', undefined, f.admin.cookie);
    expect(detail.status).toBe(200);
    expect(detail.headers.get('Cache-Control')).toContain('no-store');
    expect(await detail.json()).toMatchObject({
      member: { tier: 'Founding member', role: 'student' },
    });
    expect(f.db.sqlite.prepare('SELECT COUNT(*) n FROM entitlement').get()?.n).toBe(0);
    expect((await f.request(`${path}/password-reset`, 'POST', {}, f.admin.cookie)).status).toBe(
      409,
    );
  });
  it('allows only the owner to close a student and revokes sessions without erasing history', async () => {
    const f = await fixture(),
      path = `/api/admin/next/members/${f.student.id}/close`,
      body = {
        typedConfirmation: 'CLOSE ACCOUNT',
        reason: 'Reviewed local fixture account closure',
      };
    expect((await f.request(path, 'POST', body, f.admin.cookie)).status).toBe(403);
    expect((await f.request(path, 'POST', {}, f.owner.cookie)).status).toBe(400);
    expect(
      (await f.request(`/api/admin/next/members/${f.owner.id}/close`, 'POST', body, f.owner.cookie))
        .status,
    ).toBe(403);
    expect((await f.request(path, 'POST', body, f.owner.cookie)).status).toBe(200);
    expect(
      f.db.sqlite.prepare('SELECT status FROM app_account WHERE user_id=?').get(f.student.id)
        ?.status,
    ).toBe('CLOSED');
    expect(
      f.db.sqlite.prepare('SELECT COUNT(*) n FROM session WHERE userId=?').get(f.student.id)?.n,
    ).toBe(0);
    expect(f.db.sqlite.prepare('SELECT id FROM "user" WHERE id=?').get(f.student.id)?.id).toBe(
      f.student.id,
    );
  });
});
