import { afterEach, describe, expect, it, vi } from 'vitest';
import * as delivery from '../communication/delivery';
import { parseRuntimeConfig } from '@lms/config';
import { app } from '../app';
import { communicationTestDatabase } from '../communication/test-database';
import { createAuth, createActivation, initializeProvisionedAccount } from './better-auth';
import { openCommunicationPayload } from './security';
import { communicationMailBody } from '../communication/delivery';
import type { Bindings } from '../types';
const databases: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  databases.splice(0).forEach((f) => f.sqlite.close());
});
async function fixture(active = true) {
  const f = communicationTestDatabase();
  databases.push(f);
  const env: Bindings = {
    APP_ENV: 'local',
    APP_NAME: 'Recovery Fixture',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    DB: f.database,
    BETTER_AUTH_SECRET: 'local-only-fixture-secret-at-least-32-characters',
    PUBLIC_APP_URL: 'http://localhost:5173',
    RESOURCE_NAMESPACE: 'course-shop-local',
    TURNSTILE_MODE: 'test',
    TURNSTILE_SECRET_KEY: 'fixture-only-key',
    LOG_LEVEL: 'error',
    DEV_PROVISION_KEY: 'local-only-fixture-provision-key-000',
  };
  const config = parseRuntimeConfig(env);
  const auth = createAuth(f.database, config);
  const { user } = await auth.api.createUser({
    body: { email: 'student@example.test', name: 'Fixture Student', role: 'student' },
  });
  await initializeProvisionedAccount(f.database, {
    userId: user.id,
    displayName: 'Fixture Student',
  });
  const activation = await createActivation(f.database, config, user);
  async function request(
    path: string,
    body: Record<string, unknown>,
    challenge = 'local-turnstile-pass',
    origin = config.publicAppUrl.origin,
    execution?: ExecutionContext,
  ) {
    return app.request(
      `${config.publicAppUrl.origin}${path}`,
      {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          'x-turnstile-token': challenge,
        },
        body: JSON.stringify(body),
      },
      env,
      execution,
    );
  }
  if (active)
    expect(
      (
        await request('/api/auth/shop/activate', {
          token: activation,
          password: 'old-fixture-password',
        })
      ).status,
    ).toBe(200);
  async function ask(
    email = user.email,
    redirectTo = `${config.publicAppUrl.origin}/reset-password`,
  ) {
    return request('/api/auth/request-password-reset', { email, redirectTo });
  }
  async function resetToken() {
    const job = f.sqlite
      .prepare(
        "SELECT * FROM communication_job WHERE kind='PASSWORD_RESET' ORDER BY created_at DESC LIMIT 1",
      )
      .get()!;
    const payload = JSON.parse(
      await openCommunicationPayload(String(job.payload_ciphertext), env.BETTER_AUTH_SECRET),
    ) as { token: string; url: string };
    return { ...payload, job };
  }
  return { ...f, env, config, user, activation, request, ask, resetToken };
}
describe('real pinned Better Auth recovery boundaries', () => {
  it('wakes only the newly queued recovery job in waitUntil without waiting for the provider', async () => {
    const f = await fixture();
    const tasks: Promise<unknown>[] = [];
    const execution = {
      waitUntil: (task: Promise<unknown>) => tasks.push(task),
    } as unknown as ExecutionContext;
    let finish!: (value: { accepted: number; failed: number; blocked: number }) => void;
    const send = vi.spyOn(delivery, 'deliverCommunications').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const response = await f.request(
      '/api/auth/request-password-reset',
      {
        email: f.user.email,
        redirectTo: `${f.config.publicAppUrl.origin}/reset-password`,
      },
      'local-turnstile-pass',
      f.config.publicAppUrl.origin,
      execution,
    );
    expect(response.status).toBe(200);
    const { job } = await f.resetToken();
    expect(send).toHaveBeenCalledExactlyOnceWith(f.env, { passwordResetJobId: job.id });
    expect(tasks).toHaveLength(1);
    expect(job.status).toBe('PENDING');
    finish({ accepted: 1, failed: 0, blocked: 0 });
    await Promise.all(tasks);
    const unknown = await f.request(
      '/api/auth/request-password-reset',
      {
        email: 'missing@example.test',
        redirectTo: `${f.config.publicAppUrl.origin}/reset-password`,
      },
      'local-turnstile-pass',
      f.config.publicAppUrl.origin,
      execution,
    );
    expect(await unknown.json()).toEqual(await response.json());
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps a durable queued job and successful public envelope when the wake-up fails', async () => {
    const f = await fixture();
    const tasks: Promise<unknown>[] = [];
    vi.spyOn(delivery, 'deliverCommunications').mockRejectedValue(new Error('synthetic failure'));
    const response = await f.request(
      '/api/auth/request-password-reset',
      {
        email: f.user.email,
        redirectTo: `${f.config.publicAppUrl.origin}/reset-password`,
      },
      'local-turnstile-pass',
      f.config.publicAppUrl.origin,
      { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as unknown as ExecutionContext,
    );
    expect(response.status).toBe(200);
    await Promise.all(tasks);
    expect((await f.resetToken()).job.status).toBe('PENDING');
  });

  it('reveals saved learner profile only through a live activation token and saves reviewed fields on activation', async () => {
    const f = await fixture(false);
    const avatar = `data:image/png;base64,${btoa('\x89PNG\r\n\x1a\nfixture')}`;
    f.sqlite
      .prepare(
        `UPDATE profile SET display_name='Saved Name', first_name='Saved', last_name='Learner',
        bio='Saved biography' WHERE user_id=?`,
      )
      .run(f.user.id);
    const invalid = await f.request('/api/account/activation/profile', { token: 'x'.repeat(32) });
    expect(invalid.status).toBe(400);
    const preview = await f.request('/api/account/activation/profile', { token: f.activation });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({
      recovered: true,
      profile: {
        displayName: 'Saved Name',
        firstName: 'Saved',
        lastName: 'Learner',
        bio: 'Saved biography',
      },
    });
    const activated = await f.request('/api/auth/shop/activate', {
      token: f.activation,
      password: '123456',
      profile: {
        displayName: 'Reviewed Name',
        firstName: 'Reviewed',
        lastName: 'Learner',
        bio: 'Updated biography',
        avatar,
      },
    });
    expect(activated.status).toBe(200);
    expect(
      f.sqlite
        .prepare(
          'SELECT display_name,first_name,last_name,bio,image_ref FROM profile WHERE user_id=?',
        )
        .get(f.user.id),
    ).toEqual({
      display_name: 'Reviewed Name',
      first_name: 'Reviewed',
      last_name: 'Learner',
      bio: 'Updated biography',
      image_ref: avatar,
    });
    expect(f.sqlite.prepare('SELECT name FROM "user" WHERE id=?').get(f.user.id)?.name).toBe(
      'Reviewed Name',
    );
    expect(
      (await f.request('/api/account/activation/profile', { token: f.activation })).status,
    ).toBe(400);
  });
  it('reissues only pending activation, invalidates the old link and preserves identity/access without credentials', async () => {
    const f = await fixture(false);
    const before = f.sqlite.prepare('SELECT * FROM "user"').all();
    const old = f.sqlite.prepare('SELECT id FROM activation_token').get()!;
    const ask = (email = f.user.email, turnstileToken = 'local-turnstile-pass') =>
      f.request('/api/account/activation/resend', { email, turnstileToken });
    expect((await ask(f.user.email, 'bad')).status).toBe(403);
    const known = await ask();
    const unknown = await ask('missing@example.test');
    expect(known.status).toBe(200);
    expect(await known.json()).toEqual(await unknown.json());
    expect(
      f.sqlite.prepare('SELECT invalidated_at FROM activation_token WHERE id=?').get(String(old.id))
        ?.invalidated_at,
    ).not.toBeNull();
    expect(
      f.sqlite
        .prepare('SELECT COUNT(*) AS n FROM activation_token WHERE invalidated_at IS NULL')
        .get()?.n,
    ).toBe(1);
    expect(f.sqlite.prepare('SELECT * FROM "user"').all()).toEqual(before);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM account').get()?.n).toBe(0);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM entitlement').get()?.n).toBe(0);
    expect(
      f.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM security_audit_event WHERE event_type='ACTIVATION_RESENT'",
        )
        .get()?.n,
    ).toBe(1);
    expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(429);
  });
  it.each([
    ['/api/account/activation/resend', 'a new activation link'],
    ['/api/auth/request-password-reset', 'a forgotten password before the first one was set'],
  ])('emails the new link at once when %s is asked for %s', async (path) => {
    const f = await fixture(false);
    const tasks: Promise<unknown>[] = [];
    const send = vi.spyOn(delivery, 'deliverCommunications').mockRejectedValue(new Error('down'));
    const ask = (email: string) =>
      f.request(
        path,
        path.startsWith('/api/auth/')
          ? { email, redirectTo: `${f.config.publicAppUrl.origin}/reset-password` }
          : { email, turnstileToken: 'local-turnstile-pass' },
        'local-turnstile-pass',
        f.config.publicAppUrl.origin,
        { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as unknown as ExecutionContext,
      );
    const known = await ask(f.user.email.toUpperCase());
    expect(known.status).toBe(200);
    await Promise.all(tasks);
    const live = f.sqlite
      .prepare('SELECT source_key FROM activation_token WHERE invalidated_at IS NULL')
      .all() as { source_key: string }[];
    expect(live).toHaveLength(1);
    const activationKey = `${live[0]!.source_key}:communication`;
    expect(send).toHaveBeenCalledExactlyOnceWith(f.env, { activationKey });
    // A failed send stays queued for the cron tick.
    const job = f.sqlite
      .prepare('SELECT status,payload_ciphertext FROM communication_job WHERE logical_key=?')
      .get(activationKey) as { payload_ciphertext: string; status: string };
    expect(job.status).toBe('PENDING');

    const unknown = await ask('missing@example.test');
    expect(await unknown.json()).toEqual(await known.json());
    expect(send).toHaveBeenCalledTimes(1);

    const token = new URL(
      await openCommunicationPayload(job.payload_ciphertext, f.env.BETTER_AUTH_SECRET),
    ).searchParams.get('token');
    expect((await f.request('/api/account/activation/profile', { token })).status).toBe(200);
  });
  it('opens the activation page for the shop owner, not only for learners', async () => {
    const f = await fixture(false);
    f.sqlite.prepare('UPDATE "user" SET role=\'super_admin\' WHERE id=?').run(f.user.id);
    const page = await f.request('/api/account/activation/profile', { token: f.activation });
    expect(page.status).toBe(200);
    f.sqlite.prepare('UPDATE activation_token SET expires_at=?').run(new Date(0).toISOString());
    expect(
      (await f.request('/api/account/activation/profile', { token: f.activation })).status,
    ).toBe(400);
  });
  it('does not reissue activation to an active account', async () => {
    const f = await fixture();
    const tokens = f.sqlite.prepare('SELECT * FROM activation_token').all();
    const jobs = f.sqlite.prepare('SELECT * FROM communication_job').all();
    expect(
      (
        await f.request('/api/account/activation/resend', {
          email: f.user.email,
          turnstileToken: 'local-turnstile-pass',
        })
      ).status,
    ).toBe(200);
    expect(f.sqlite.prepare('SELECT * FROM activation_token').all()).toEqual(tokens);
    expect(f.sqlite.prepare('SELECT * FROM communication_job').all()).toEqual(jobs);
  });
  it('requires Turnstile, same-origin redirect and gives unknown-email the same successful envelope', async () => {
    const f = await fixture();
    expect(
      (
        await f.request(
          '/api/auth/request-password-reset',
          { email: f.user.email, redirectTo: 'http://localhost:5173/reset-password' },
          'bad',
        )
      ).status,
    ).toBe(403);
    expect((await f.ask(f.user.email, 'https://attacker.example/reset-password')).status).toBe(403);
    const known = await f.ask();
    const unknown = await f.ask('missing@example.test');
    expect(known.status).toBe(200);
    expect(await unknown.json()).toEqual(await known.json());
    expect(
      f.sqlite
        .prepare("SELECT count(*) AS n FROM communication_job WHERE kind='PASSWORD_RESET'")
        .get()?.n,
    ).toBe(1);
  });
  it('resets a normal active student, consumes token once, revokes sessions, preserves role/state and emits audit', async () => {
    const f = await fixture();
    expect((await f.ask()).status).toBe(200);
    const reset = await f.resetToken();
    expect(reset.token).toMatch(/^[a-zA-Z0-9]{24}$/);
    const body = await communicationMailBody(
      reset.job as never,
      f.config,
      'LMS <fixture@example.test>',
    );
    expect(body.text).toContain(`/reset-password#token=${reset.token}`);
    const before = f.sqlite.prepare('SELECT * FROM app_account').all();
    const grants = f.sqlite.prepare('SELECT * FROM entitlement').all();
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM session').get()?.n).toBe(1);
    expect(
      (await f.request('/api/auth/reset-password', { token: reset.token, newPassword: '12345' }))
        .status,
    ).toBe(400);
    expect(
      (
        await f.request(
          '/api/auth/reset-password',
          { token: reset.token, newPassword: '123456' },
          'bad',
        )
      ).status,
    ).toBe(403);
    expect(
      (await f.request('/api/auth/reset-password', { token: reset.token, newPassword: '123456' }))
        .status,
    ).toBe(200);
    expect(
      (
        await f.request('/api/auth/reset-password', {
          token: reset.token,
          newPassword: 'another-fixture-password',
        })
      ).status,
    ).toBe(400);
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM session').get()?.n).toBe(0);
    expect(f.sqlite.prepare('SELECT * FROM app_account').all()).toEqual(before);
    expect(f.sqlite.prepare('SELECT * FROM entitlement').all()).toEqual(grants);
    expect(
      f.sqlite
        .prepare(
          "SELECT count(*) AS n FROM security_audit_event WHERE event_type='PASSWORD_RESET' AND outcome='SUCCESS'",
        )
        .get()?.n,
    ).toBe(1);
    expect(
      (
        await f.request('/api/auth/sign-in/email', {
          email: f.user.email,
          password: 'old-fixture-password',
        })
      ).status,
    ).toBe(401);
    expect(
      (await f.request('/api/auth/sign-in/email', { email: f.user.email, password: '123456' }))
        .status,
    ).toBe(200);
    expect(f.sqlite.prepare('SELECT role FROM "user" WHERE id=?').get(f.user.id)?.role).toBe(
      'student',
    );
  });
  it('does not send recovery for pending activation, or use reset to create a credential', async () => {
    const f = await fixture(false);
    expect((await f.ask()).status).toBe(200);
    expect(
      f.sqlite
        .prepare("SELECT count(*) AS n FROM communication_job WHERE kind='PASSWORD_RESET'")
        .get()?.n,
    ).toBe(0);
    expect(
      f.sqlite.prepare("SELECT count(*) AS n FROM account WHERE providerId='credential'").get()?.n,
    ).toBe(0);
  });
  it.each(['expired', 'blocked'] as const)(
    'rejects %s token before password or session mutation',
    async (failure) => {
      const f = await fixture();
      await f.ask();
      const { token } = await f.resetToken();
      if (failure === 'expired')
        f.sqlite
          .prepare('UPDATE verification SET expiresAt=? WHERE identifier=?')
          .run(new Date(Date.now() - 60_000).toISOString(), `reset-password:${token}`);
      else
        f.sqlite
          .prepare("UPDATE app_account SET status='SECURITY_BLOCKED' WHERE user_id=?")
          .run(f.user.id);
      const accounts = f.sqlite.prepare('SELECT * FROM account').all();
      const sessions = f.sqlite.prepare('SELECT * FROM session').all();
      expect(
        (
          await f.request('/api/auth/reset-password', {
            token,
            newPassword: 'new-fixture-password',
          })
        ).status,
      ).toBe(400);
      expect(f.sqlite.prepare('SELECT * FROM account').all()).toEqual(accounts);
      expect(f.sqlite.prepare('SELECT * FROM session').all()).toEqual(sessions);
    },
  );
  it('publishes only a public site key, never runtime or provider secrets', async () => {
    const f = await fixture();
    f.env.TURNSTILE_SITE_KEY = '0xPublicFixtureSiteKey';
    const response = await app.request(
      'http://localhost:5173/api/account/recovery-config',
      {},
      f.env,
    );
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({
      freeRegistrationEnabled: false,
      googleSignInEnabled: false,
      mode: 'local',
      siteKey: '0xPublicFixtureSiteKey',
    });
  });
});
