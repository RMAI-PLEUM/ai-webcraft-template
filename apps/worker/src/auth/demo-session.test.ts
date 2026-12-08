import { afterEach, describe, expect, it } from 'vitest';

import { app } from '../app';
import { communicationTestDatabase } from '../communication/test-database';
import type { Bindings } from '../types';
import { DEMO_STUDENT_EMAIL } from './better-auth';

const databases: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => databases.splice(0).forEach((fixture) => fixture.sqlite.close()));

const at = '2026-11-12T00:00:00.000Z';

function fixture(
  environment: 'local' | 'staging' | 'production',
  learner: { role?: string; status?: string; email?: string } = {},
) {
  const database = communicationTestDatabase();
  databases.push(database);
  const local = environment === 'local';
  const origin = local ? 'http://localhost:5173' : `https://${environment}.example.com`;
  database.sqlite
    .prepare(
      `INSERT INTO "user" (id,name,email,emailVerified,role,createdAt,updatedAt)
       VALUES ('learner','Sample Learner',?,1,?,?,?)`,
    )
    .run(learner.email ?? DEMO_STUDENT_EMAIL, learner.role ?? 'student', at, at);
  database.sqlite
    .prepare(
      `INSERT INTO app_account (user_id,status,activated_at,created_at,updated_at)
       VALUES ('learner',?,?,?,?)`,
    )
    .run(learner.status ?? 'ACTIVE', at, at, at);
  const env: Bindings = {
    APP_ENV: environment,
    APP_NAME: 'Demo session fixture',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    DB: database.database,
    BETTER_AUTH_SECRET: 'fixture-only-demo-session-secret-at-least-32-chars',
    PUBLIC_APP_URL: origin,
    RESOURCE_NAMESPACE: `course-shop-${environment}`,
    TURNSTILE_MODE: local ? 'test' : 'cloudflare',
    TURNSTILE_SECRET_KEY: 'fixture-only-key',
    LOG_LEVEL: 'error',
    ...(local ? { DEV_PROVISION_KEY: 'local-only-fixture-provision-key-000' } : {}),
  };
  const signIn = (from = origin) =>
    app.request(
      `${origin}/api/auth/shop/demo-session`,
      { method: 'POST', headers: { Origin: from, 'Content-Type': 'application/json' }, body: '{}' },
      env,
    );
  const get = (path: string, cookie?: string) =>
    app.request(`${origin}${path}`, cookie ? { headers: { Cookie: cookie } } : {}, env);
  return { ...database, env, signIn, get };
}

function cookieOf(response: Response): string {
  return (response.headers.get('set-cookie') ?? '')
    .split(/,(?=\s*[^;,\s]+=)/)
    .map((part) => part.split(';')[0]!.trim())
    .filter(Boolean)
    .join('; ');
}

describe('local template preview sign-in', () => {
  it('signs a local preview in as the sample student, with a real session cookie', async () => {
    const f = fixture('local');
    const response = await f.signIn();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'SIGNED_IN' });
    const me = await f.get('/api/account/me', cookieOf(response));
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      account: { email: DEMO_STUDENT_EMAIL, role: 'student' },
    });
  });

  it.each(['staging', 'production'] as const)('does not exist on %s', async (environment) => {
    const f = fixture(environment);
    const response = await f.signIn();
    expect(response.status).toBe(404);
    expect(response.headers.get('set-cookie') ?? '').not.toContain('session_token');
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM session').get()).toMatchObject({ n: 0 });
  });

  it('never signs in an admin, an inactive account or anyone else', async () => {
    for (const learner of [
      { role: 'admin' },
      { role: 'super_admin' },
      { email: 'someone@example.test' },
    ]) {
      const response = await fixture('local', learner).signIn();
      expect(response.status).toBe(404);
    }
    const pending = await fixture('local', { status: 'PENDING_ACTIVATION' }).signIn();
    expect(pending.status).toBeGreaterThanOrEqual(400);
    expect(pending.headers.get('set-cookie') ?? '').not.toContain('session_token');
  });

  it('refuses a cross-site request or one without an Origin', async () => {
    const f = fixture('local');
    const response = await f.signIn('https://attacker.example');
    expect(response.status).toBe(403);
    const bare = await app.request(
      `${f.env.PUBLIC_APP_URL}/api/auth/shop/demo-session`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      f.env,
    );
    expect(bare.status).toBe(403);
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM session').get()).toMatchObject({ n: 0 });
  });

  it('leaves anonymous requests signed out: private APIs still answer 401', async () => {
    const f = fixture('local');
    for (const path of ['/api/account/me', '/api/learning/courses'])
      expect((await f.get(path)).status).toBe(401);
  });
});
