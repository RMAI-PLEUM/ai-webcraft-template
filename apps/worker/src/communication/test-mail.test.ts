import { afterEach, describe, expect, it, vi } from 'vitest';

import { app } from '../app';
import type { Bindings } from '../types';
import { communicationTestDatabase } from './test-database';
import { TEST_MAIL_EVENT } from './test-mail';

const ID = 'mail-test-0123456789abcdef01234567';
// Staging never sends to reserved domains, so this is the mail provider's documented test sink.
const OWNER = 'delivered@resend.dev';

function site(overrides: Partial<Bindings> = {}) {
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
    DB: database,
    ...overrides,
  } as Bindings;
  /** What `pnpm staging:test-mail` writes with the owner's Cloudflare sign-in. */
  const request = (id = ID, at = new Date().toISOString()) =>
    sqlite
      .prepare(
        `INSERT INTO security_audit_event (id,event_type,outcome,reason_code,occurred_at)
        VALUES (?,?,'SUCCESS','REQUESTED',?)`,
      )
      .run(id, TEST_MAIL_EVENT, at);
  const ask = (body: unknown = { requestId: ID }) =>
    app.request(
      'https://sample.example.workers.dev/api/setup/test-mail',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      env,
    );
  const state = () =>
    sqlite
      .prepare('SELECT outcome, reason_code FROM security_audit_event WHERE id=?')
      .get(`${ID}:result`);
  return { ask, request, state };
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

describe('pnpm staging:test-mail on the test site', () => {
  it('sends one sample email to the test recipient, once per request', async () => {
    const send = resend();
    const { ask, request, state } = site();
    request();
    expect(await (await ask()).json()).toEqual({ sent: true });
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails');
    const mail = JSON.parse(String(init.body)) as { subject: string; to: string[]; html: string };
    expect(mail.to).toEqual([OWNER]);
    expect(mail.subject).toContain('อีเมลทดสอบ');
    expect(mail.html).toContain('https://sample.example.workers.dev/');
    expect(state()).toEqual({ outcome: 'SUCCESS', reason_code: 'SENT' });

    expect(await (await ask()).json()).toEqual({ sent: false, reason: 'used' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not exist without a request row, or anywhere but the test site', async () => {
    const send = resend();
    for (const body of [{}, { requestId: 'mail-test-x' }, { requestId: ID }, null])
      expect((await site().ask(body)).status).toBe(404);
    // Elsewhere the request never reaches a mail step (a production setup this bare fails earlier).
    for (const APP_ENV of ['production', 'local']) {
      const { ask, request, state } = site({ APP_ENV } as Partial<Bindings>);
      request();
      expect([404, 500]).toContain((await ask()).status);
      expect(state()).toBeUndefined();
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses an old request', async () => {
    const send = resend();
    const { ask, request } = site();
    request(ID, new Date(Date.now() - 11 * 60_000).toISOString());
    expect(await (await ask()).json()).toEqual({ sent: false, reason: 'expired' });
    expect(send).not.toHaveBeenCalled();
  });

  it('says why nothing was sent', async () => {
    const send = resend();
    const cases: [Partial<Bindings>, string][] = [
      [{ MAIL_SEND_ENABLED: 'false' }, 'mail-off'],
      [{ MAIL_TEST_RECIPIENT_EMAIL: '' }, 'no-test-recipient'],
      [{ RESEND_API_KEY: '' }, 'not-ready'],
    ];
    for (const [overrides, reason] of cases) {
      const { ask, request, state } = site(overrides);
      request();
      expect(await (await ask()).json()).toEqual({ sent: false, reason });
      expect(state()).toMatchObject({ outcome: 'FAILED' });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('passes on the status when Resend refuses', async () => {
    resend(403);
    const { ask, request, state } = site();
    request();
    expect(await (await ask()).json()).toEqual({ sent: false, reason: 'provider', status: 403 });
    expect(state()).toEqual({ outcome: 'FAILED', reason_code: 'MAIL_PROVIDER_403' });
  });
});
