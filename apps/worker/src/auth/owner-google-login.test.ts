import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRuntimeConfig } from '@lms/config';
import { app } from '../app';
import { communicationTestDatabase } from '../communication/test-database';
import type { Bindings } from '../types';
import { createAuthOptions } from './better-auth';

const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const origin = 'https://learn.example.com';
afterEach(() => {
  fixtures.splice(0).forEach((f) => f.sqlite.close());
  vi.unstubAllGlobals();
});

function fixture() {
  const f = communicationTestDatabase();
  fixtures.push(f);
  const env: Bindings = {
    APP_ENV: 'production',
    APP_NAME: 'Owner Google fixture',
    PUBLIC_APP_URL: origin,
    RESOURCE_NAMESPACE: 'course-shop-production',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    GOOGLE_OAUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'fixture.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'fixture-only-client-secret',
    BETTER_AUTH_SECRET: 'fixture-only-owner-google-secret-not-a-real-secret',
    TURNSTILE_MODE: 'cloudflare',
    TURNSTILE_SECRET_KEY: 'fixture-only-turnstile',
    LOG_LEVEL: 'error',
    DB: f.database,
  };
  const now = new Date().toISOString();
  f.sqlite
    .prepare(
      `INSERT INTO "user" (id,name,email,emailVerified,role,createdAt,updatedAt)
       VALUES ('owner','Existing Owner','owner@gmail.com',1,'super_admin',?,?)`,
    )
    .run(now, now);
  f.sqlite
    .prepare(
      `INSERT INTO app_account (user_id,status,created_at,updated_at)
       VALUES ('owner','ACTIVE',?,?)`,
    )
    .run(now, now);
  f.sqlite
    .prepare(
      `INSERT INTO profile (user_id,display_name,joined_at,updated_at)
       VALUES ('owner','Existing display name',?,?)`,
    )
    .run(now, now);
  f.sqlite
    .prepare(
      `INSERT INTO account (id,accountId,providerId,userId,password,createdAt,updatedAt)
       VALUES ('credential','owner','credential','owner','unchanged-fixture-password',?,?)`,
    )
    .run(now, now);
  const claims: Record<string, unknown> = {
    sub: 'fixture-google-owner-sub',
    email: 'owner@gmail.com',
    email_verified: true,
    name: 'Provider display name must not overwrite local profile',
  };
  const transport = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({
        keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'fixture-key', alg: 'RS256' }],
      });
    }
    if (url !== 'https://oauth2.googleapis.com/token') throw Error('Unexpected network request');
    const seconds = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture-key' })).toString(
      'base64url',
    );
    const payload = Buffer.from(
      JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: env.GOOGLE_CLIENT_ID,
        iat: seconds,
        exp: seconds + 300,
        ...claims,
      }),
    ).toString('base64url');
    const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), keys.privateKey);
    return Response.json({
      access_token: 'fixture-only-access-token',
      token_type: 'Bearer',
      expires_in: 300,
      scope: 'openid email profile',
      id_token: `${header}.${payload}.${Buffer.from(signature).toString('base64url')}`,
    });
  });
  vi.stubGlobal('fetch', transport);
  async function login() {
    const start = await app.request(
      origin + '/api/auth/sign-in/social',
      {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          callbackURL: origin + '/courses',
          disableRedirect: true,
        }),
      },
      env,
    );
    expect(start.status).toBe(200);
    const url = new URL(((await start.json()) as { url: string }).url);
    const cookie = cookies(start);
    return app.request(
      `${origin}/api/auth/callback/google?code=fixture-code&state=${url.searchParams.get('state')}`,
      { headers: { Cookie: cookie } },
      env,
    );
  }
  function unchangedState() {
    return {
      users: f.sqlite.prepare('SELECT * FROM "user" ORDER BY id').all(),
      credentials: f.sqlite.prepare("SELECT * FROM account WHERE providerId='credential'").all(),
      profiles: f.sqlite.prepare('SELECT * FROM profile ORDER BY user_id').all(),
      accounts: f.sqlite.prepare('SELECT * FROM app_account ORDER BY user_id').all(),
      entitlements: f.sqlite.prepare('SELECT * FROM entitlement ORDER BY id').all(),
    };
  }
  return { ...f, env, claims, login, unchangedState, transport };
}

function cookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

describe('Owner Google linking: actual OAuth handlers with local database and simulated Google', () => {
  it('links and signs in the same Owner repeatedly without changing profile, password or entitlements', async () => {
    const f = fixture();
    const before = f.unchangedState();
    for (let i = 0; i < 2; i++) {
      const response = await f.login();
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(origin + '/courses');
      expect(cookies(response)).toContain('shop.session_token');
      const me = await app.request(
        origin + '/api/account/me',
        { headers: { Cookie: cookies(response) } },
        f.env,
      );
      expect(me.status).toBe(200);
      expect(f.unchangedState()).toEqual(before);
    }
    expect(
      f.sqlite.prepare("SELECT userId,accountId FROM account WHERE providerId='google'").all(),
    ).toEqual([{ userId: 'owner', accountId: 'fixture-google-owner-sub' }]);
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM communication_job').get()).toMatchObject({
      n: 0,
    });
  });

  it.each(['PENDING_ACTIVATION', 'DISABLED', 'CLOSED', 'SECURITY_BLOCKED'])(
    'does not link or sign in a %s Owner',
    async (status) => {
      const f = fixture();
      f.sqlite.prepare('UPDATE app_account SET status=?').run(status);
      const response = await f.login();
      expect(response.headers.get('location')).toContain('error=GOOGLE_ACCOUNT_LINK_NOT_ALLOWED');
      expect(
        f.sqlite.prepare("SELECT COUNT(*) n FROM account WHERE providerId='google'").get(),
      ).toMatchObject({ n: 0 });
      expect(f.sqlite.prepare('SELECT COUNT(*) n FROM session').get()).toMatchObject({ n: 0 });
    },
  );

  it('rejects unverified Google email before linking', async () => {
    const f = fixture();
    f.claims.email_verified = false;
    const response = await f.login();
    expect(response.headers.get('location')).not.toBe(origin + '/courses');
    expect(
      f.sqlite.prepare("SELECT COUNT(*) n FROM account WHERE providerId='google'").get(),
    ).toMatchObject({ n: 0 });
  });

  it('rejects an unverified local Owner and a banned Owner', async () => {
    const f = fixture();
    f.sqlite.prepare('UPDATE "user" SET emailVerified=0').run();
    expect((await f.login()).headers.get('location')).not.toBe(origin + '/courses');
    f.sqlite.prepare('UPDATE "user" SET emailVerified=1,banned=1').run();
    expect((await f.login()).headers.get('location')).not.toBe(origin + '/courses');
    expect(
      f.sqlite.prepare("SELECT COUNT(*) n FROM account WHERE providerId='google'").get(),
    ).toMatchObject({ n: 0 });
  });

  it('requires Google-authoritative ownership for a non-Gmail Owner', async () => {
    const f = fixture();
    f.sqlite.prepare('UPDATE "user" SET email=?').run('owner@example.test');
    f.claims.email = 'owner@example.test';
    expect((await f.login()).headers.get('location')).toContain(
      'error=GOOGLE_ACCOUNT_LINK_NOT_ALLOWED',
    );
    f.claims.hd = 'example.test';
    expect((await f.login()).headers.get('location')).toBe(origin + '/courses');
  });

  it('rejects a different Google subject after an Owner has already linked Google', async () => {
    const f = fixture();
    expect((await f.login()).headers.get('location')).toBe(origin + '/courses');
    f.claims.sub = 'different-google-sub';
    expect((await f.login()).headers.get('location')).toContain(
      'error=GOOGLE_ACCOUNT_LINK_NOT_ALLOWED',
    );
    expect(
      f.sqlite.prepare("SELECT COUNT(*) n FROM account WHERE providerId='google'").get(),
    ).toMatchObject({ n: 1 });
  });

  it('rejects a target-user mismatch even for matching verified Owner email', async () => {
    const f = fixture();
    const validate = createAuthOptions(f.database, parseRuntimeConfig(f.env)).user.validateUserInfo;
    expect(
      await validate({
        user: { id: 'another-account', email: 'owner@gmail.com', emailVerified: true },
        source: {
          action: 'link-account',
          method: 'oauth',
          oauth: { providerId: 'google', profile: f.claims },
        },
      }),
    ).toMatchObject({ error: 'GOOGLE_ACCOUNT_LINK_NOT_ALLOWED' });
  });

  it('does not promote another Google user or grant a paid course', async () => {
    const f = fixture();
    const now = new Date().toISOString();
    f.sqlite
      .prepare(
        `INSERT INTO course (id,slug,title,description,status,visibility,created_at,updated_at)
         VALUES ('11111111-1111-4111-8111-111111111111','sample-course','Sample Course','','PUBLISHED','LISTED',?,?)`,
      )
      .run(now, now);
    f.claims.email = 'new-free@example.com';
    const response = await f.login();
    expect(response.headers.get('location')).toBe(origin + '/courses');
    expect(
      f.sqlite.prepare('SELECT role FROM "user" WHERE email=?').get('new-free@example.com'),
    ).toMatchObject({ role: 'student' });
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM entitlement').get()).toMatchObject({ n: 0 });
    const media = await app.request(
      origin + '/api/learning/courses/sample-course/lessons/locked/video-playback',
      { headers: { Cookie: cookies(response) } },
      f.env,
    );
    expect(media.status).toBe(403);
    expect(await media.text()).not.toContain('X-Amz-Signature');
  });

  it('preserves a paid learner and every existing entitlement on Google login', async () => {
    const f = fixture();
    f.sqlite.prepare('UPDATE "user" SET role=\'student\'').run();
    const now = new Date().toISOString();
    f.sqlite
      .prepare(
        `INSERT INTO entitlement
      (id,user_id,resource_type,resource_id,source_type,source_id,status,starts_at,granted_at,created_at,updated_at)
      VALUES ('paid-grant','owner','COURSE','existing-course','PURCHASE','existing-purchase','ACTIVE',?,?,?,?)`,
      )
      .run(now, now, now, now);
    const before = f.unchangedState();
    expect((await f.login()).headers.get('location')).toBe(origin + '/courses');
    expect(f.unchangedState()).toEqual(before);
  });

  it('denies forged OAuth state without creating a Google binding or session', async () => {
    const f = fixture();
    const response = await app.request(
      origin + '/api/auth/callback/google?code=fake&state=forged',
      {},
      f.env,
    );
    expect(response.headers.get('location')).not.toBe(origin + '/courses');
    expect(
      f.sqlite.prepare("SELECT COUNT(*) n FROM account WHERE providerId='google'").get(),
    ).toMatchObject({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM session').get()).toMatchObject({ n: 0 });
    expect(f.transport).not.toHaveBeenCalled();
  });
});
