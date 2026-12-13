import { afterEach, describe, expect, it, vi } from 'vitest';

import { app } from '../app';
import { communicationTestDatabase } from '../communication/test-database';
import type { Bindings } from '../types';
import { bootstrapOwner } from './owner-bootstrap';

const APPROVAL = 'setup-000000000000000000000000';
// Staging never sends to reserved domains, so this is the mail provider's documented test sink.
const OWNER = 'delivered@resend.dev';

function shop(overrides: Partial<Bindings> = {}) {
  const { database, sqlite } = communicationTestDatabase();
  const env = {
    APP_ENV: 'staging',
    APP_NAME: 'Sample Shop',
    RESOURCE_NAMESPACE: 'course-shop-staging',
    PUBLIC_APP_URL: 'https://sample.example.workers.dev',
    AUTH_PASSWORD_ONLY_ENABLED: 'true',
    BETTER_AUTH_SECRET: 'test-only-encryption-secret-000000000000000',
    TURNSTILE_MODE: 'cloudflare',
    TURNSTILE_SECRET_KEY: 'fixture-only-key',
    LOG_LEVEL: 'error',
    MAIL_SEND_ENABLED: 'true',
    MAIL_FROM: 'Sample Shop <onboarding@resend.dev>',
    MAIL_TEST_RECIPIENT_EMAIL: OWNER,
    RESEND_API_KEY: 're_fixture_only',
    OWNER_BOOTSTRAP_EMAIL: OWNER,
    OWNER_BOOTSTRAP_APPROVAL_ID: APPROVAL,
    OWNER_BOOTSTRAP_EXPIRES_AT: new Date(Date.now() + 1_800_000).toISOString(),
    DB: database,
    ...overrides,
  } as Bindings;
  const count = (table: string) =>
    sqlite.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get()?.n as number;
  const ask = (body: unknown = { approvalId: APPROVAL }, headers: Record<string, string> = {}) =>
    app.request(
      'https://sample.example.workers.dev/api/setup/owner',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      },
      env,
    );
  return { ask, count, env, sqlite };
}

function resend(status = 200) {
  const send = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ id: 'email-fixture-0001' }), { status }),
  );
  vi.stubGlobal('fetch', send);
  return send;
}

afterEach(() => vi.unstubAllGlobals());

describe('creating the shop owner right after the first deploy', () => {
  it('creates the owner and sends the password email at once, and only once', async () => {
    const send = resend();
    const { ask, count, sqlite } = shop();
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sent: true });
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails');
    const mail = JSON.parse(String(init.body)) as { subject: string; text: string; to: string[] };
    expect(mail.to).toEqual([OWNER]);
    expect(mail.subject).toContain('ตั้งรหัสผ่านเจ้าของร้าน');
    expect(mail.text).toContain('/activate?token=');
    expect(sqlite.prepare('SELECT status FROM communication_job').get()?.status).toBe('SENT');

    expect(await (await ask()).json()).toEqual({ sent: false });
    expect(send).toHaveBeenCalledTimes(1);
    for (const table of ['user', 'activation_token', 'communication_job'])
      expect(count(table)).toBe(1);
  });

  it('never returns the link or the address', async () => {
    resend();
    const response = await shop().ask();
    expect(Object.keys((await response.json()) as object)).toEqual(['sent']);
  });

  it('does not exist without the exact approval id or after the settings are gone', async () => {
    const send = resend();
    for (const body of [{}, { approvalId: '' }, { approvalId: `${APPROVAL}0` }, null, 'text']) {
      const { ask, count } = shop();
      expect((await ask(body)).status).toBe(404);
      expect(count('user')).toBe(0);
    }
    for (const overrides of [
      { OWNER_BOOTSTRAP_APPROVAL_ID: '' },
      { OWNER_BOOTSTRAP_EXPIRES_AT: new Date(Date.now() - 1).toISOString() },
    ]) {
      const { ask, count } = shop(overrides);
      expect((await ask()).status).toBe(404);
      expect((await ask({ approvalId: '' })).status).toBe(404);
      expect(count('user')).toBe(0);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses a request from another website', async () => {
    const send = resend();
    const { ask, count } = shop();
    expect((await ask(undefined, { Origin: 'https://other.example' })).status).toBe(403);
    expect(count('user')).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('leaves the email queued for the schedule when Resend is down', async () => {
    resend(503);
    const { ask, sqlite } = shop();
    expect(await (await ask()).json()).toEqual({ sent: false });
    expect(
      sqlite
        .prepare('SELECT status, delivery_review_required AS review FROM communication_job')
        .get(),
    ).toMatchObject({ status: 'FAILED', review: 0 });
  });

  it('never touches a shop that already has another account', async () => {
    const send = resend();
    const { ask, count, sqlite } = shop();
    const now = new Date().toISOString();
    sqlite
      .prepare('INSERT INTO "user" (id,name,email,role,createdAt,updatedAt) VALUES (?,?,?,?,?,?)')
      .run('existing', 'Existing', 'someone@example.test', 'student', now, now);
    expect(await (await ask()).json()).toEqual({ sent: false });
    expect(count('user')).toBe(1);
    expect(count('activation_token')).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps one working link when the schedule runs at the same moment', async () => {
    const send = resend();
    const { ask, count, env, sqlite } = shop();
    await Promise.allSettled([ask(), bootstrapOwner(env), ask()]);
    await ask();
    for (const table of ['user', 'activation_token', 'communication_job'])
      expect(count(table)).toBe(1);
    expect(
      sqlite.prepare('SELECT invalidated_at FROM activation_token').get()?.invalidated_at,
    ).toBe(null);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
