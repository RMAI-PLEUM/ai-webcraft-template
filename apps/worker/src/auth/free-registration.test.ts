import { shop } from '@lms/shop';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { app } from '../app';
import { communicationTestDatabase } from '../communication/test-database';
import * as delivery from '../communication/delivery';
import { deliverCommunications } from '../communication/delivery';
import { openCommunicationPayload, sealCommunicationPayload } from './security';
import { createAuth } from './better-auth';
import { parseRuntimeConfig } from '@lms/config';
import type { Bindings } from '../types';

const databases: ReturnType<typeof communicationTestDatabase>[] = [];
afterEach(() => databases.splice(0).forEach((fixture) => fixture.sqlite.close()));

function fixture() {
  const database = communicationTestDatabase();
  databases.push(database);
  const env: Bindings = {
    APP_ENV: 'local',
    APP_NAME: 'Free registration fixture',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    FREE_REGISTRATION_ENABLED: 'true',
    MAIL_SEND_ENABLED: 'true',
    MAIL_FROM: 'LMS Next <test@example.com>',
    RESEND_API_KEY: 're_fixture_only',
    DB: database.database,
    BETTER_AUTH_SECRET: 'local-only-fixture-secret-at-least-32-characters',
    PUBLIC_APP_URL: 'http://localhost:5173',
    RESOURCE_NAMESPACE: 'course-shop-local',
    TURNSTILE_MODE: 'test',
    TURNSTILE_SECRET_KEY: 'fixture-only-key',
    LOG_LEVEL: 'error',
    DEV_PROVISION_KEY: 'local-only-fixture-provision-key-000',
  };
  const request = (body: Record<string, unknown>, origin = env.PUBLIC_APP_URL) =>
    app.request(
      `${env.PUBLIC_APP_URL}/api/auth/shop/free-register`,
      {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      env,
    );
  return { ...database, env, request };
}

const body = {
  displayName: 'New Learner',
  email: 'learner@example.test',
  turnstileToken: 'local-turnstile-pass',
};

describe('isolated free registration', () => {
  it('creates only a pending identity and activation message, never a course entitlement', async () => {
    const f = fixture();
    const response = await f.request(body);
    expect(response.status).toBe(200);
    const account = f.sqlite
      .prepare(
        `SELECT aa.status, u.emailVerified FROM app_account aa
       JOIN "user" u ON u.id=aa.user_id WHERE u.email=?`,
      )
      .get(body.email) as { status: string; emailVerified: number };
    expect(account).toEqual({ status: 'PENDING_ACTIVATION', emailVerified: 0 });
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM entitlement').get()).toMatchObject({ n: 0 });
    expect(
      f.sqlite
        .prepare(`SELECT kind,logical_key,status FROM communication_job WHERE recipient_email=?`)
        .get(body.email),
    ).toMatchObject({ kind: 'ACCOUNT_ACTIVATION', status: 'PENDING' });
    const repeat = await f.request(body);
    expect(repeat.status).toBe(409);
    expect(await repeat.json()).toMatchObject({ code: 'EMAIL_PENDING_ACTIVATION' });
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM "user"').get()).toMatchObject({ n: 1 });
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM communication_job').get()).toMatchObject({
      n: 1,
    });
  });

  it('creates an account and activation mail for a plus-addressed email', async () => {
    const f = fixture();
    const email = 'learner+ebook@example.test';
    expect((await f.request({ ...body, email })).status).toBe(200);
    expect(f.sqlite.prepare('SELECT email FROM "user"').get()).toMatchObject({ email });
    expect(
      f.sqlite.prepare('SELECT kind FROM communication_job WHERE recipient_email=?').get(email),
    ).toMatchObject({ kind: 'ACCOUNT_ACTIVATION' });
  });

  it('wakes only the new signup mail, and keeps it queued if the wake-up fails', async () => {
    const f = fixture();
    const tasks: Promise<unknown>[] = [];
    const send = vi.spyOn(delivery, 'deliverCommunications').mockRejectedValue(new Error('down'));
    const response = await app.request(
      `${f.env.PUBLIC_APP_URL}/api/auth/shop/free-register`,
      {
        method: 'POST',
        headers: { Origin: f.env.PUBLIC_APP_URL, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      f.env,
      { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as unknown as ExecutionContext,
    );
    expect(response.status).toBe(200);
    await Promise.all(tasks);
    const job = f.sqlite.prepare('SELECT logical_key,status FROM communication_job').get() as {
      logical_key: string;
      status: string;
    };
    expect(send).toHaveBeenCalledExactlyOnceWith(f.env, { freeRegistrationKey: job.logical_key });
    expect(job.status).toBe('PENDING');
    send.mockRestore();
  });

  it('delivers only the keyed signup mail when woken by a request', async () => {
    const f = fixture();
    const email = 'delivered@resend.dev';
    expect((await f.request({ ...body, email })).status).toBe(200);
    expect((await f.request({ ...body, email: 'other@resend.dev' })).status).toBe(200);
    const job = f.sqlite
      .prepare('SELECT logical_key FROM communication_job WHERE recipient_email=?')
      .get(email) as { logical_key: string };
    const env: Bindings = {
      ...f.env,
      APP_ENV: 'production',
      PUBLIC_APP_URL: 'https://learn.example.com',
      RESOURCE_NAMESPACE: 'course-shop-production',
      TURNSTILE_MODE: 'cloudflare',
    };
    delete env.DEV_PROVISION_KEY;
    const recipients: unknown[] = [];
    await deliverCommunications(env, {
      freeRegistrationKey: job.logical_key,
      fetcher: async (_url, init) => {
        recipients.push((JSON.parse(String(init?.body)) as { to: unknown }).to);
        return Response.json({ id: 'provider-message' });
      },
    });
    expect(JSON.stringify(recipients)).not.toContain('other@resend.dev');
    expect(
      f.sqlite
        .prepare('SELECT status FROM communication_job WHERE recipient_email=?')
        .get('other@resend.dev'),
    ).toMatchObject({ status: 'PENDING' });
  });

  it('rejects cross-origin and failed security challenges before writing an account', async () => {
    const f = fixture();
    expect((await f.request(body, 'https://attacker.example')).status).toBe(403);
    expect((await f.request({ ...body, turnstileToken: 'bad' })).status).toBe(403);
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM "user"').get()).toMatchObject({ n: 0 });
  });

  it('reports an existing account without overwriting it or sending mail', async () => {
    const f = fixture();
    const auth = createAuth(f.database, parseRuntimeConfig(f.env));
    await auth.api.createUser({
      body: { email: 'Learner@Example.Test', name: 'Existing Paid Learner', role: 'student' },
    });
    const response = await f.request(body);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'EMAIL_ALREADY_REGISTERED' });
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM "user"').get()).toMatchObject({ n: 1 });
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM communication_job').get()).toMatchObject({
      n: 0,
    });
  });

  it('requires the emailed link before account activation and still grants no paid course', async () => {
    const f = fixture();
    expect((await f.request(body)).status).toBe(200);
    const row = f.sqlite
      .prepare(`SELECT payload_ciphertext FROM communication_job WHERE recipient_email=?`)
      .get(body.email) as { payload_ciphertext: string };
    const link = await openCommunicationPayload(row.payload_ciphertext, f.env.BETTER_AUTH_SECRET);
    const token = new URL(link).searchParams.get('token');
    expect(token).toBeTruthy();
    const profile = await app.request(
      `${f.env.PUBLIC_APP_URL}/api/account/activation/profile`,
      {
        method: 'POST',
        headers: { Origin: f.env.PUBLIC_APP_URL, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      },
      f.env,
    );
    expect(profile.status).toBe(200);
    expect(await profile.json()).toMatchObject({ freeRegistration: true });
    const activated = await app.request(
      `${f.env.PUBLIC_APP_URL}/api/auth/shop/activate`,
      {
        method: 'POST',
        headers: { Origin: f.env.PUBLIC_APP_URL, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password: 'learner-password-123' }),
      },
      f.env,
    );
    expect(activated.status).toBe(200);
    expect(f.sqlite.prepare('SELECT status FROM app_account').get()).toMatchObject({
      status: 'ACTIVE',
    });
    expect(f.sqlite.prepare('SELECT count(*) AS n FROM entitlement').get()).toMatchObject({ n: 0 });
  });

  it('reissues an expired free signup link using the isolated mail queue', async () => {
    const f = fixture();
    expect((await f.request(body)).status).toBe(200);
    const old = f.sqlite
      .prepare('SELECT id,payload_ciphertext FROM communication_job WHERE recipient_email=?')
      .get(body.email) as { id: string; payload_ciphertext: string };
    const oldToken = new URL(
      await openCommunicationPayload(old.payload_ciphertext, f.env.BETTER_AUTH_SECRET),
    ).searchParams.get('token');
    const resend = await app.request(
      `${f.env.PUBLIC_APP_URL}/api/account/activation/resend`,
      {
        method: 'POST',
        headers: { Origin: f.env.PUBLIC_APP_URL, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: body.email, turnstileToken: body.turnstileToken }),
      },
      f.env,
    );
    expect(resend.status).toBe(200);
    expect(
      f.sqlite
        .prepare('SELECT status,last_error_code FROM communication_job WHERE id=?')
        .get(old.id),
    ).toMatchObject({ status: 'FAILED', last_error_code: 'ACTIVATION_SUPERSEDED' });
    const fresh = f.sqlite
      .prepare(`SELECT payload_ciphertext,logical_key FROM communication_job WHERE id<>?`)
      .get(old.id) as { payload_ciphertext: string; logical_key: string };
    expect(fresh.logical_key).toMatch(/^free-registration:.+:resend:.+:communication$/);
    const newToken = new URL(
      await openCommunicationPayload(fresh.payload_ciphertext, f.env.BETTER_AUTH_SECRET),
    ).searchParams.get('token');
    expect(newToken).not.toBe(oldToken);
  });

  it('delivers the free-registration mail with the shop brand on a deployed shop', async () => {
    const f = fixture();
    // Provider is mocked; the successful-delivery fixture must not use a reserved domain.
    const body = {
      displayName: 'New Learner',
      email: 'delivered@resend.dev',
      turnstileToken: 'local-turnstile-pass',
    };
    expect((await f.request(body)).status).toBe(200);
    const row = f.sqlite
      .prepare('SELECT payload_ciphertext FROM communication_job WHERE recipient_email=?')
      .get(body.email) as { payload_ciphertext: string };
    const localLink = await openCommunicationPayload(
      row.payload_ciphertext,
      f.env.BETTER_AUTH_SECRET,
    );
    const deployedLink = localLink.replace(f.env.PUBLIC_APP_URL, 'https://staging.example.com');
    f.sqlite
      .prepare('UPDATE communication_job SET payload_ciphertext=?')
      .run(await sealCommunicationPayload(deployedLink, f.env.BETTER_AUTH_SECRET));
    const env: Bindings = {
      ...f.env,
      APP_ENV: 'staging',
      PUBLIC_APP_URL: 'https://staging.example.com',
      RESOURCE_NAMESPACE: 'course-shop-staging',
      TURNSTILE_MODE: 'cloudflare',
    };
    delete env.DEV_PROVISION_KEY;
    const result = await deliverCommunications(env, {
      fetcher: async (_url, init) => {
        const mail = JSON.parse(String(init?.body)) as {
          subject: string;
          html: string;
          text: string;
        };
        expect(mail.subject).toContain(`สมัครสมาชิก ${shop.email.brandName}`);
        expect(mail.html).toContain('ยืนยันอีเมลและสมัครสมาชิก');
        expect(mail.text).toContain('คอร์สที่มีค่าใช้จ่ายยังต้องสมัครเรียนแยกต่างหาก');
        return Response.json({ id: 'provider-message-123' });
      },
    });
    expect(result).toMatchObject({ accepted: 1, failed: 0 });
  });
});
