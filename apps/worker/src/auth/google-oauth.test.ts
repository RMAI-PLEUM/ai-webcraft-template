import { afterEach, describe, expect, it } from 'vitest';

import { parseRuntimeConfig } from '@lms/config';
import { app } from '../app';
import { communicationTestDatabase } from '../communication/test-database';
import type { Bindings } from '../types';
import { activateVerifiedGoogleLearner, createAuthOptions } from './better-auth';

const fixtures: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => fixtures.splice(0).forEach((fixture) => fixture.sqlite.close()));

function fixture() {
  const database = communicationTestDatabase();
  fixtures.push(database);
  const env: Bindings = {
    APP_ENV: 'staging',
    APP_NAME: 'LMS Next Google fixture',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    BETTER_AUTH_SECRET: 'local-only-google-fixture-secret-at-least-32-characters',
    DB: database.database,
    GOOGLE_OAUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'fixture.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'fixture-client-secret',
    LOG_LEVEL: 'error',
    PUBLIC_APP_URL: 'https://staging.example.com',
    RESOURCE_NAMESPACE: 'course-shop-staging',
    TURNSTILE_MODE: 'cloudflare',
    TURNSTILE_SECRET_KEY: 'fixture-turnstile-secret',
  };
  return { ...database, env };
}

function addGoogleIdentity(
  fixture: ReturnType<typeof communicationTestDatabase>,
  options: { emailVerified?: boolean; role?: string } = {},
) {
  const now = new Date().toISOString();
  fixture.sqlite
    .prepare(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, role)
       VALUES ('google-learner', 'Google Learner', 'google@example.test', ?, ?, ?, ?)`,
    )
    .run(options.emailVerified === false ? 0 : 1, now, now, options.role ?? 'student');
  fixture.sqlite
    .prepare(
      `INSERT INTO account (id, accountId, providerId, userId, createdAt, updatedAt)
       VALUES ('google-provider-account', 'google-sub-1', 'google', 'google-learner', ?, ?)`,
    )
    .run(now, now);
}

describe('Google sign-in safety for isolated LMS Next', () => {
  it('advertises an actual OAuth endpoint only when configured and disables account linking', async () => {
    const f = fixture();
    const options = createAuthOptions(f.database, parseRuntimeConfig(f.env));
    expect(options.account?.accountLinking?.enabled).toBe(false);
    expect(options.socialProviders?.google.clientId).toBe(f.env.GOOGLE_CLIENT_ID);
    const availability = await app.request(
      `${f.env.PUBLIC_APP_URL}/api/account/recovery-config`,
      undefined,
      f.env,
    );
    expect(await availability.json()).toMatchObject({ googleSignInEnabled: true });
    const response = await app.request(
      `${f.env.PUBLIC_APP_URL}/api/auth/sign-in/social`,
      {
        method: 'POST',
        headers: { Origin: f.env.PUBLIC_APP_URL, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          disableRedirect: true,
          callbackURL: '/courses',
        }),
      },
      f.env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { url: string };
    expect(new URL(body.url).origin).toBe('https://accounts.google.com');
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM "user"').get()).toMatchObject({ n: 0 });
  });

  it('activates a verified Google learner without granting a paid course', async () => {
    const f = fixture();
    addGoogleIdentity(f);
    await activateVerifiedGoogleLearner(f.database, 'google-learner');
    expect(
      f.sqlite.prepare(`SELECT status FROM app_account WHERE user_id='google-learner'`).get(),
    ).toMatchObject({ status: 'ACTIVE' });
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM entitlement').get()).toMatchObject({ n: 0 });
  });

  it('rejects unverified and privileged identities without writing learner access', async () => {
    const unverified = fixture();
    addGoogleIdentity(unverified, { emailVerified: false });
    await expect(
      activateVerifiedGoogleLearner(unverified.database, 'google-learner'),
    ).rejects.toThrow();
    expect(unverified.sqlite.prepare('SELECT count(*) AS n FROM app_account').get()).toMatchObject({
      n: 0,
    });

    const privileged = fixture();
    addGoogleIdentity(privileged, { role: 'admin' });
    await expect(
      activateVerifiedGoogleLearner(privileged.database, 'google-learner'),
    ).rejects.toThrow();
    expect(privileged.sqlite.prepare('SELECT count(*) AS n FROM app_account').get()).toMatchObject({
      n: 0,
    });
  });
});
