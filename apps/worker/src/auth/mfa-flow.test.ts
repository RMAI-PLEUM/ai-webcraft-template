import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { parseRuntimeConfig } from '@lms/config';

import { app } from '../app';
import { communicationTestDatabase } from '../communication/test-database';
import type { Bindings } from '../types';
import { createActivation, createAuth, initializeProvisionedAccount } from './better-auth';

const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => fixtures.splice(0).forEach((fixture) => fixture.sqlite.close()));

// RFC 6238 helper for generated local fixtures only. Never used for an Owner account.
function fixtureTotp(uri: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const encoded = new URL(uri).searchParams.get('secret')!.replace(/=/g, '').toUpperCase();
  let buffer = 0;
  let bits = 0;
  const bytes = [];
  for (const character of encoded) {
    buffer = (buffer << 5) | alphabet.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 255);
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const offset = hash[hash.length - 1]! & 15;
  const truncated =
    ((hash[offset]! & 127) << 24) |
    (hash[offset + 1]! << 16) |
    (hash[offset + 2]! << 8) |
    hash[offset + 3]!;
  return (truncated % 1_000_000).toString().padStart(6, '0');
}

async function fixture(passwordOnly = false) {
  const f = communicationTestDatabase();
  fixtures.push(f);
  const env: Bindings = {
    APP_ENV: 'local',
    AUTH_PASSWORD_ONLY_ENABLED: String(passwordOnly),
    APP_NAME: 'MFA Fixture',
    DB: f.database,
    BETTER_AUTH_SECRET: 'local-test-encryption-secret-at-least-32-characters',
    DEV_PROVISION_KEY: 'local-test-provision-key-at-least-20',
    PUBLIC_APP_URL: 'http://localhost:5173',
    RESOURCE_NAMESPACE: 'course-shop-local',
    TURNSTILE_MODE: 'test',
    TURNSTILE_SECRET_KEY: 'test-only-key',
    LOG_LEVEL: 'error',
  };
  const config = parseRuntimeConfig(env);
  const auth = createAuth(f.database, config);
  const { user } = await auth.api.createUser({
    body: { email: 'owner@example.test', name: 'Test Owner', role: 'admin' },
  });
  await initializeProvisionedAccount(f.database, { userId: user.id, displayName: 'Test Owner' });
  const token = await createActivation(f.database, config, user);
  const cookies = new Map<string, string>();
  async function request(
    path: string,
    body?: Record<string, unknown>,
    origin: string | null = config.publicAppUrl.origin,
  ) {
    const response = await app.request(
      `${config.publicAppUrl.origin}${path}`,
      {
        method: body ? 'POST' : 'GET',
        headers: {
          ...(origin ? { Origin: origin } : {}),
          'Content-Type': 'application/json',
          Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      env,
    );
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';')[0]!;
      const equal = pair.indexOf('=');
      const key = pair.slice(0, equal);
      const value = pair.slice(equal + 1);
      if (!value || /max-age=0/i.test(cookie)) cookies.delete(key);
      else cookies.set(key, value);
    }
    return response;
  }
  const activated = await request('/api/auth/shop/activate', {
    token,
    password: 'fixture-password',
  });
  expect(activated.status).toBe(200);
  return { ...f, env, user, request, cookies };
}

describe('Owner password-only administrator policy', () => {
  it.each(['admin', 'super_admin'] as const)(
    'signs an already enrolled %s in with password only',
    async (role) => {
      const f = await fixture();
      // Enroll a generated fixture through the pinned plugin before switching policy.
      // Never read or write an actual Owner's MFA secret or credential.
      const enrollment = (await (
        await f.request('/api/auth/two-factor/enable', {
          password: 'fixture-password',
          method: 'totp',
        })
      ).json()) as { totpURI: string };
      expect(
        (
          await f.request('/api/auth/two-factor/verify-totp', {
            code: fixtureTotp(enrollment.totpURI),
            trustDevice: false,
          })
        ).status,
      ).toBe(200);
      f.env.AUTH_PASSWORD_ONLY_ENABLED = 'true';
      f.sqlite
        .prepare('UPDATE "user" SET role=?,twoFactorEnabled=1 WHERE id=?')
        .run(role, f.user.id);
      await f.request('/api/auth/sign-out', {});
      const login = await f.request('/api/auth/sign-in/email', {
        email: f.user.email,
        password: 'fixture-password',
      });
      expect(login.status).toBe(200);
      expect(await login.json()).not.toHaveProperty('twoFactorRedirect');
      const me = await f.request('/api/account/me');
      expect(me.status).toBe(200);
      expect(await me.json()).toMatchObject({
        account: { role, passwordOnlyAuthentication: true, twoFactorEnabled: false },
      });
      expect((await f.request('/api/admin/probe')).status).toBe(200);
      expect((await f.request('/api/super-admin/probe')).status).toBe(
        role === 'super_admin' ? 200 : 403,
      );
      expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM recent_auth').get()?.n).toBe(0);
      expect(
        (await f.request('/api/account/recent-auth', { password: 'fixture-password' })).status,
      ).toBe(404);
      expect(
        (await f.request('/api/auth/two-factor/enable', { password: 'fixture-password' })).status,
      ).toBe(404);
    },
  );

  it('permits media creation without fresh authentication but still denies students and anonymous callers', async () => {
    const f = await fixture(true);
    Object.assign(f.env, {
      MEDIA_MASTER: {},
      MEDIA_DELIVERY: {},
      MEDIA_MASTER_BUCKET: 'course-shop-local-media-master',
      MEDIA_DELIVERY_BUCKET: 'course-shop-local-media-delivery',
      R2_ACCOUNT_ID: 'fixture-account',
      R2_ACCESS_KEY_ID: 'fixture-key',
      R2_SECRET_ACCESS_KEY: 'fixture-secret',
    });
    const body = {
      displayName: 'Fixture video',
      originalFilename: 'fixture.mp4',
      mediaType: 'VIDEO',
      contentType: 'video/mp4',
    };
    const created = await f.request('/api/admin/media', body);
    expect(created.status).toBe(201);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM recent_auth').get()?.n).toBe(0);
    f.sqlite.prepare('UPDATE "user" SET role=? WHERE id=?').run('student', f.user.id);
    expect((await f.request('/api/admin/media', body)).status).toBe(403);
    expect((await f.request('/api/admin/probe')).status).toBe(403);
    expect((await f.request('/api/super-admin/probe')).status).toBe(403);
    expect((await f.request('/api/admin/courses')).status).toBe(403);
    await f.request('/api/auth/sign-out', {});
    expect((await f.request('/api/admin/media', body)).status).toBe(401);
    expect((await f.request('/api/super-admin/probe')).status).toBe(401);
  });

  it('still rejects wrong passwords, disabled accounts, cross-origin login and expired sessions', async () => {
    const f = await fixture(true);
    await f.request('/api/auth/sign-out', {});
    expect(
      (
        await f.request('/api/auth/sign-in/email', {
          email: f.user.email,
          password: 'wrong-password',
        })
      ).status,
    ).not.toBe(200);
    expect(
      (
        await f.request(
          '/api/auth/sign-in/email',
          { email: f.user.email, password: 'fixture-password' },
          'https://untrusted.example',
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await f.request('/api/auth/sign-in/email', {
          email: f.user.email,
          password: 'fixture-password',
        })
      ).status,
    ).toBe(200);
    f.sqlite
      .prepare('UPDATE session SET expiresAt=?')
      .run(new Date(Date.now() - 60000).toISOString());
    expect((await f.request('/api/admin/probe')).status).toBe(401);
    f.sqlite.prepare("UPDATE app_account SET status='DISABLED' WHERE user_id=?").run(f.user.id);
    expect(
      (
        await f.request('/api/auth/sign-in/email', {
          email: f.user.email,
          password: 'fixture-password',
        })
      ).status,
    ).not.toBe(200);
  });
});

describe('pinned Better Auth MFA through the application boundary (legacy policy / rollback)', () => {
  it('bounds recent-auth attempts per user across normal sign-out and sign-in', async () => {
    const f = await fixture();
    for (let attempt = 0; attempt < 10; attempt++) {
      expect(
        (await f.request('/api/account/recent-auth', { password: 'wrong-password' })).status,
      ).toBe(403);
    }
    const blocked = await f.request('/api/account/recent-auth', {
      password: 'fixture-password',
    });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Cache-Control')).toBe('no-store, private');
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM recent_auth').get()?.n).toBe(0);
    expect(
      f.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM security_audit_event WHERE event_type='RECENT_AUTH_VERIFIED' AND outcome='FAILED'",
        )
        .get()?.n,
    ).toBe(10);
    await f.request('/api/auth/sign-out', {});
    expect(
      (
        await f.request('/api/auth/sign-in/email', {
          email: f.user.email,
          password: 'fixture-password',
        })
      ).status,
    ).toBe(200);
    expect(
      (await f.request('/api/account/recent-auth', { password: 'fixture-password' })).status,
    ).toBe(429);
  });

  it('retains password-only recent authentication for ordinary students', async () => {
    const f = await fixture();
    // Generated local fixture only, never an actual learner or Owner role write.
    f.sqlite.prepare('UPDATE "user" SET role=? WHERE id=?').run('student', f.user.id);
    expect(
      (await f.request('/api/account/recent-auth', { password: 'fixture-password' })).status,
    ).toBe(200);
    expect(f.sqlite.prepare('SELECT mfa_verified_at FROM recent_auth').get()).toEqual({
      mfa_verified_at: null,
    });
    expect((await f.request('/api/admin/probe')).status).toBe(403);
  });

  it('records recent authentication only after the current password and required Superadmin TOTP succeed', async () => {
    const f = await fixture();
    const wrongAdminPassword = await f.request('/api/account/recent-auth', {
      password: 'wrong-password',
    });
    expect(wrongAdminPassword.status).toBe(403);
    expect(wrongAdminPassword.headers.get('Cache-Control')).toBe('no-store, private');
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM recent_auth').get()?.n).toBe(0);

    const admin = await f.request('/api/account/recent-auth', {
      password: 'fixture-password',
    });
    expect(admin.status).toBe(200);
    expect(admin.headers.get('Cache-Control')).toBe('no-store, private');
    const adminResult = (await admin.json()) as { authenticatedAt: string };
    expect(Number.isFinite(Date.parse(adminResult.authenticatedAt))).toBe(true);
    expect(f.sqlite.prepare('SELECT user_id,mfa_verified_at FROM recent_auth').get()).toEqual({
      user_id: f.user.id,
      mfa_verified_at: null,
    });

    const enrollmentResponse = await f.request('/api/auth/two-factor/enable', {
      password: 'fixture-password',
      method: 'totp',
    });
    expect(enrollmentResponse.status).toBe(200);
    const enrollment = (await enrollmentResponse.json()) as { totpURI: string };
    expect(
      (
        await f.request('/api/auth/two-factor/verify-totp', {
          code: fixtureTotp(enrollment.totpURI),
          trustDevice: false,
        })
      ).status,
    ).toBe(200);
    // Local fixture setup only. Never promote or rewrite an actual Owner in staging.
    f.sqlite.prepare('UPDATE "user" SET role=? WHERE id=?').run('super_admin', f.user.id);
    expect(await (await f.request('/api/account/me')).json()).toMatchObject({
      account: { role: 'super_admin', twoFactorEnabled: true },
    });
    // Enrollment rotates the session; its old recent-auth evidence must not carry over.
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM recent_auth').get()?.n).toBe(0);

    const crossOrigin = await f.request(
      '/api/account/recent-auth',
      { password: 'fixture-password', totpCode: fixtureTotp(enrollment.totpURI) },
      'https://untrusted.example',
    );
    expect(crossOrigin.ok).toBe(false);
    expect(
      (
        await f.request(
          '/api/account/recent-auth',
          { password: 'fixture-password', totpCode: fixtureTotp(enrollment.totpURI) },
          null,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await f.request('/api/account/recent-auth', {
          password: 'fixture-password',
          totpCode: 'not-six-digits',
        })
      ).status,
    ).toBe(400);
    expect(
      (await f.request('/api/account/recent-auth', { password: 'fixture-password' })).status,
    ).toBe(403);
    expect(
      (
        await f.request('/api/account/recent-auth', {
          password: 'wrong-password',
          totpCode: fixtureTotp(enrollment.totpURI),
        })
      ).ok,
    ).toBe(false);
    const correct = fixtureTotp(enrollment.totpURI);
    expect(
      (
        await f.request('/api/account/recent-auth', {
          password: 'fixture-password',
          totpCode: correct === '000000' ? '111111' : '000000',
        })
      ).ok,
    ).toBe(false);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM recent_auth').get()?.n).toBe(0);
    expect(
      f.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM security_audit_event WHERE event_type='RECENT_AUTH_VERIFIED' AND outcome='SUCCESS'",
        )
        .get()?.n,
    ).toBe(1);

    const superadmin = await f.request('/api/account/recent-auth', {
      password: 'fixture-password',
      totpCode: fixtureTotp(enrollment.totpURI),
    });
    expect(superadmin.status).toBe(200);
    const superResult = (await superadmin.json()) as { authenticatedAt: string };
    const evidence = f.sqlite
      .prepare('SELECT session_id,user_id,password_verified_at,mfa_verified_at FROM recent_auth')
      .get();
    expect(evidence).toMatchObject({
      session_id: f.sqlite.prepare('SELECT id FROM session').get()?.id,
      user_id: f.user.id,
      password_verified_at: superResult.authenticatedAt,
      mfa_verified_at: expect.any(String),
    });
    expect(
      f.sqlite
        .prepare(
          "SELECT actor_user_id,subject_user_id,outcome FROM security_audit_event WHERE event_type='RECENT_AUTH_VERIFIED' ORDER BY occurred_at DESC LIMIT 1",
        )
        .get(),
    ).toEqual({ actor_user_id: f.user.id, subject_user_id: f.user.id, outcome: 'SUCCESS' });
    await f.request('/api/auth/sign-out', {});
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM recent_auth').get()?.n).toBe(0);
    expect(
      (
        await f.request('/api/account/recent-auth', {
          password: 'fixture-password',
          totpCode: fixtureTotp(enrollment.totpURI),
        })
      ).status,
    ).toBe(401);
  });

  it('requires password, verifies enrollment, rotates the session, and keeps the role unchanged', async () => {
    const f = await fixture();
    const before = await f.request('/api/account/me');
    expect(before.headers.get('Cache-Control')).toBe('no-store, private');
    expect(await before.json()).toMatchObject({
      account: { role: 'admin', twoFactorEnabled: false },
    });
    const wrong = await f.request('/api/auth/two-factor/enable', {
      password: 'wrong-password',
      method: 'totp',
    });
    expect(wrong.ok).toBe(false);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM twoFactor').get()?.n).toBe(0);
    const crossOrigin = await f.request(
      '/api/auth/two-factor/enable',
      { password: 'fixture-password', method: 'totp' },
      'https://untrusted.example',
    );
    expect(crossOrigin.ok).toBe(false);
    const enabled = await f.request('/api/auth/two-factor/enable', {
      password: 'fixture-password',
      method: 'totp',
    });
    expect(enabled.status).toBe(200);
    expect(enabled.headers.get('Cache-Control')).toBe('no-store, private');
    const enrollment = (await enabled.json()) as { totpURI: string; backupCodes: string[] };
    expect(enrollment.backupCodes.length).toBeGreaterThan(0);
    expect(
      f.sqlite.prepare('SELECT twoFactorEnabled FROM "user" WHERE id=?').get(f.user.id)
        ?.twoFactorEnabled,
    ).toBe(0);
    const correct = fixtureTotp(enrollment.totpURI);
    const invalid = correct === '000000' ? '111111' : '000000';
    expect(
      (await f.request('/api/auth/two-factor/verify-totp', { code: invalid, trustDevice: false }))
        .ok,
    ).toBe(false);
    expect(f.sqlite.prepare('SELECT verified FROM twoFactor').get()?.verified).toBe(0);
    const oldSession = f.sqlite.prepare('SELECT id FROM session').get()?.id;
    expect(
      (await f.request('/api/auth/two-factor/verify-totp', { code: correct, trustDevice: false }))
        .status,
    ).toBe(200);
    expect(f.sqlite.prepare('SELECT verified FROM twoFactor').get()?.verified).toBe(1);
    expect(f.sqlite.prepare('SELECT id FROM session').get()?.id).not.toBe(oldSession);
    const me = await (await f.request('/api/account/me')).json();
    expect(me).toMatchObject({ account: { role: 'admin', twoFactorEnabled: true } });
    expect(JSON.stringify(me)).not.toContain('token');
    expect((await f.request('/api/super-admin/probe')).status).toBe(403);
    const audit = f.sqlite
      .prepare(
        "SELECT subject_user_id,outcome FROM security_audit_event WHERE event_type='MFA_VERIFIED' ORDER BY occurred_at DESC LIMIT 1",
      )
      .get();
    expect(audit).toMatchObject({ subject_user_id: f.user.id, outcome: 'SUCCESS' });
    const signedOut = await f.request('/api/auth/sign-out', {});
    expect(signedOut.status).toBe(200);
    expect(await signedOut.json()).toMatchObject({ success: true });
    expect((await f.request('/api/account/me')).status).toBe(401);
    expect((await f.request('/api/admin/probe')).status).toBe(401);
    expect(
      f.sqlite.prepare('SELECT role,twoFactorEnabled FROM "user" WHERE id=?').get(f.user.id),
    ).toMatchObject({ role: 'admin', twoFactorEnabled: 1 });
  });

  it('does not authenticate after password-only or wrong OTP; accepts a real OTP and a one-use recovery code', async () => {
    const f = await fixture();
    const enrollment = (await (
      await f.request('/api/auth/two-factor/enable', {
        password: 'fixture-password',
        method: 'totp',
      })
    ).json()) as { totpURI: string; backupCodes: string[] };
    await f.request('/api/auth/two-factor/verify-totp', {
      code: fixtureTotp(enrollment.totpURI),
      trustDevice: false,
    });
    await f.request('/api/auth/sign-out', {});
    const login = await f.request('/api/auth/sign-in/email', {
      email: f.user.email,
      password: 'fixture-password',
    });
    expect(await login.json()).toMatchObject({ twoFactorRedirect: true });
    expect((await f.request('/api/account/me')).status).toBe(401);
    const correct = fixtureTotp(enrollment.totpURI);
    expect(
      (
        await f.request('/api/auth/two-factor/verify-totp', {
          code: correct === '000000' ? '111111' : '000000',
          trustDevice: false,
        })
      ).ok,
    ).toBe(false);
    expect((await f.request('/api/account/me')).status).toBe(401);
    expect(
      (await f.request('/api/auth/two-factor/verify-totp', { code: correct, trustDevice: false }))
        .ok,
    ).toBe(true);
    expect((await f.request('/api/account/me')).status).toBe(200);
    await f.request('/api/auth/sign-out', {});
    await f.request('/api/auth/sign-in/email', {
      email: f.user.email,
      password: 'fixture-password',
    });
    expect(
      (
        await f.request('/api/auth/two-factor/verify-backup-code', {
          code: enrollment.backupCodes[0],
          trustDevice: false,
          disableSession: false,
        })
      ).ok,
    ).toBe(true);
    expect((await f.request('/api/account/me')).status).toBe(200);
    await f.request('/api/auth/sign-out', {});
    await f.request('/api/auth/sign-in/email', {
      email: f.user.email,
      password: 'fixture-password',
    });
    expect(
      (
        await f.request('/api/auth/two-factor/verify-backup-code', {
          code: enrollment.backupCodes[0],
          trustDevice: false,
          disableSession: false,
        })
      ).ok,
    ).toBe(false);
    expect((await f.request('/api/account/me')).status).toBe(401);
    expect([...f.cookies.keys()].some((key) => key.includes('trust_device'))).toBe(false);
  });
});
