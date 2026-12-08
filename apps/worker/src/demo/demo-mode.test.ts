import { afterEach, describe, expect, it, vi } from 'vitest';

import { app } from '../app';
import { DEMO_STUDENT_EMAIL } from '../auth/better-auth';
import { communicationTestDatabase } from '../communication/test-database';
import worker from '../index';
import type { Bindings } from '../types';
import { DEMO_READ_ONLY_CODE, DEMO_READ_ONLY_MESSAGE, demoWriteAllowed } from './demo-mode';

type Fixture = ReturnType<typeof communicationTestDatabase>;
const fixtures: Fixture[] = [];
afterEach(() => {
  fixtures.splice(0).forEach((fixture) => fixture.sqlite.close());
  vi.unstubAllGlobals();
});

const at = '2026-12-08T00:00:00.000Z';
const origin = 'https://demo.example.com';

function setup(environment: 'demo' | 'staging' | 'production' = 'demo') {
  const fixture = communicationTestDatabase();
  fixtures.push(fixture);
  const run = (sql: string, ...values: Array<string | number | null>) =>
    fixture.sqlite.prepare(sql).run(...values);
  for (const [id, email, role] of [
    ['learner', DEMO_STUDENT_EMAIL, 'student'],
    ['owner', 'teacher@example.com', 'super_admin'],
  ] as const) {
    run(
      `INSERT INTO "user" (id,name,email,emailVerified,role,createdAt,updatedAt) VALUES (?,?,?,1,?,?,?)`,
      id,
      id,
      email,
      role,
      at,
      at,
    );
    run(
      `INSERT INTO app_account (user_id,status,activated_at,created_at,updated_at) VALUES (?,'ACTIVE',?,?,?)`,
      id,
      at,
      at,
      at,
    );
  }
  run(
    `INSERT INTO course (id,slug,title,description,status,visibility,published_publication_id,created_at,updated_at)
     VALUES ('c1','sample-course','Sample','d','PUBLISHED','LISTED','p1',?,?)`,
    at,
    at,
  );
  run(
    `INSERT INTO course_revision (id,course_id,revision_number,structure_json,reason,created_by_user_id,published_at)
     VALUES ('r1','c1',1,'[]','fixture','owner',?)`,
    at,
  );
  run(
    `INSERT INTO course_publication
     (id,course_id,course_revision_id,publication_number,slug,title,subtitle,description,visibility,reason,published_by_user_id,published_at)
     VALUES ('p1','c1','r1',1,'sample-course','Sample',NULL,'d','LISTED','fixture','owner',?)`,
    at,
  );
  run(
    `INSERT INTO course_storefront (course_id,price,coming_soon,updated_at) VALUES ('c1',1490,0,?)`,
    at,
  );
  const env: Bindings = {
    APP_ENV: environment,
    APP_NAME: 'Course Shop (demo)',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    DB: fixture.database,
    BETTER_AUTH_SECRET: 'fixture-only-public-demo-secret-at-least-32-chars',
    FREE_REGISTRATION_ENABLED: 'false',
    LOG_LEVEL: 'error',
    MAIL_SEND_ENABLED: 'false',
    PUBLIC_APP_URL: origin,
    RESOURCE_NAMESPACE: `lms-template-${environment}`,
    TURNSTILE_MODE: 'cloudflare',
    TURNSTILE_SECRET_KEY: 'demo-has-no-sign-in-form',
  };
  const send = (path: string, init: RequestInit = {}) =>
    app.request(
      `${origin}${path}`,
      {
        ...init,
        headers: { Origin: origin, 'Content-Type': 'application/json', ...init.headers },
      },
      env,
    );
  const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
    send(path, { method: 'POST', body: JSON.stringify(body), headers });
  return { ...fixture, env, send, post };
}

function cookieOf(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

function sessions(fixture: Fixture): number {
  return (fixture.sqlite.prepare('SELECT count(*) AS n FROM session').get() as { n: number }).n;
}

describe('public demo writes', () => {
  it('lets through only reads, the demo sign-in, checkout and the lesson start', () => {
    for (const [method, path] of [
      ['GET', '/api/learning/courses'],
      ['HEAD', '/'],
      ['POST', '/api/auth/shop/demo-session'],
      ['POST', '/api/public/courses/voice-over/checkout'],
      ['POST', '/api/learning/courses/c1/lessons/l1/progress/start'],
    ])
      expect(demoWriteAllowed(method!, path!)).toBe(true);
    for (const [method, path] of [
      ['POST', '/api/auth/sign-in/email'],
      ['POST', '/api/learning/courses/c1/lessons/l1/progress/checkpoint'],
      ['POST', '/api/learning/courses/c1/lessons/l1/complete'],
      ['POST', '/api/learning/courses/c1/lessons/l1/progress/start/extra'],
      ['PUT', '/api/public/courses/voice-over/checkout'],
      ['PATCH', '/api/account/profile'],
      ['DELETE', '/api/community/posts/p1'],
    ])
      expect(demoWriteAllowed(method!, path!)).toBe(false);
  });

  it('signs every visitor in as the sample student, and only from its own pages', async () => {
    const f = setup();
    const response = await f.post('/api/auth/shop/demo-session');
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('Secure');
    const me = await f.send('/api/account/me', { headers: { Cookie: cookieOf(response) } });
    expect(await me.json()).toMatchObject({
      account: { email: DEMO_STUDENT_EMAIL, role: 'student' },
    });

    const before = sessions(f);
    const foreign = await f.post(
      '/api/auth/shop/demo-session',
      {},
      {
        Origin: 'https://attacker.example',
      },
    );
    expect(foreign.status).toBe(403);
    expect(sessions(f)).toBe(before);
  });

  it.each(['staging', 'production'] as const)('has no demo sign-in on %s', async (environment) => {
    const f = setup(environment);
    expect((await f.post('/api/auth/shop/demo-session')).status).toBe(404);
    expect(sessions(f)).toBe(0);
  });

  it('closes password sign-in, sign-up and password reset with the demo message', async () => {
    const f = setup();
    for (const [path, body] of [
      ['/api/auth/sign-in/email', { email: 'teacher@example.com', password: 'whatever-123' }],
      [
        '/api/auth/sign-up/email',
        { email: 'new@example.test', password: 'x'.repeat(12), name: 'N' },
      ],
      ['/api/auth/shop/free-register', { email: 'new@example.test', displayName: 'N' }],
      ['/api/auth/request-password-reset', { email: 'teacher@example.com' }],
    ] as const) {
      const response = await f.post(path, body);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { code: DEMO_READ_ONLY_CODE, message: DEMO_READ_ONLY_MESSAGE },
      });
    }
    expect(sessions(f)).toBe(0);
  });

  it('refuses a signed-in visitor every save: progress, profile, community', async () => {
    const f = setup();
    const cookie = cookieOf(await f.post('/api/auth/shop/demo-session'));
    for (const [method, path] of [
      ['POST', '/api/learning/courses/c1/lessons/l1/complete'],
      ['POST', '/api/learning/courses/c1/lessons/l1/progress/checkpoint'],
      ['PATCH', '/api/account/profile'],
      ['POST', '/api/community/posts'],
      ['POST', '/api/auth/sign-out'],
    ] as const) {
      const response = await f.send(path, { method, body: '{}', headers: { Cookie: cookie } });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: DEMO_READ_ONLY_CODE } });
    }
  });

  it('sends Buy to the simulated checkout page without calling Stripe', async () => {
    const f = setup();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const rows = () =>
      (
        f.sqlite
          .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
          .all() as { name: string }[]
      )
        .filter(({ name }) => name !== 'app_rate_limit')
        .map(({ name }) => f.sqlite.prepare(`SELECT count(*) AS n FROM "${name}"`).get());
    const before = rows();
    const response = await f.post('/api/public/courses/sample-course/checkout');
    expect(await response.json()).toEqual({ url: `${origin}/demo-checkout/sample-course` });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows()).toEqual(before);
  });
});

describe('public demo framing', () => {
  const context = { waitUntil: () => undefined, passThroughOnException: () => undefined };

  it('may be framed only by its own pages, and is kept out of search', async () => {
    const f = setup();
    const response = await worker.fetch!(
      new Request(`${origin}/health`) as Parameters<NonNullable<typeof worker.fetch>>[0],
      f.env,
      context as unknown as ExecutionContext,
    );
    expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'self'");
    expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  });

  it('leaves the headers of a real shop as they were', async () => {
    const f = setup('production');
    const response = await worker.fetch!(
      new Request(`${origin}/health`) as Parameters<NonNullable<typeof worker.fetch>>[0],
      f.env,
      context as unknown as ExecutionContext,
    );
    expect(response.headers.get('content-security-policy')).toBeNull();
    expect(response.headers.get('x-frame-options')).toBeNull();
  });
});
