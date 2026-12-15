import { describe, expect, it } from 'vitest';

import { maskEmail, sendTestMail } from './test-mail.mjs';

const ADDRESS = 'https://mali-cake.sample-shop.workers.dev';

function testSite(answer: { status: number; body?: unknown } | null) {
  const queries: { sql: string; params: string[] }[] = [];
  const asked: { url: string; body: string }[] = [];
  const logs: string[] = [];
  const context = {
    config: {
      PUBLIC_APP_URL: `${ADDRESS}/`,
      MAIL_TEST_RECIPIENT_EMAIL: 'owner@shop.example',
      database_id: 'db',
    },
    async api(_method: string, _path: string, body: { sql: string; params: string[] }) {
      queries.push(body);
      return { ok: true, status: 200, payload: {} };
    },
  };
  const deps = {
    log: (line: string) => logs.push(line),
    now: () => Date.parse('2030-01-01T00:00:00Z'),
    async fetch(url: string, init: { body: string }) {
      asked.push({ url, body: init.body });
      if (!answer) throw new Error('offline');
      return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status });
    },
  };
  return { asked, context, deps, logs, queries };
}

describe('pnpm staging:test-mail', () => {
  it('adds one request and asks the test site to send it, without printing the address', async () => {
    const site = testSite({ status: 200, body: { sent: true } });
    expect(await sendTestMail(site.context, site.deps)).toBe(true);
    expect(site.queries).toHaveLength(1);
    const [requestId, at] = site.queries[0]!.params;
    expect(requestId).toMatch(/^mail-test-[a-f0-9]{24}$/);
    expect(at).toBe('2030-01-01T00:00:00.000Z');
    expect(site.asked).toEqual([
      { url: `${ADDRESS}/api/setup/test-mail`, body: JSON.stringify({ requestId }) },
    ]);
    expect(site.logs.join('\n')).toContain('o***@shop.example');
    expect(site.logs.join('\n')).not.toContain('owner@');
  });

  it('says what to do when the site is older, or mail is not set up', async () => {
    const cases: [{ status: number; body?: unknown } | null, RegExp][] = [
      [{ status: 404 }, /pnpm staging:setup/],
      [{ status: 200, body: { sent: false, reason: 'not-ready' } }, /คีย์ Resend/],
      [{ status: 200, body: { sent: false, reason: 'provider', status: 403 } }, /403/],
      [null, /เปิด https/],
    ];
    for (const [answer, message] of cases) {
      const site = testSite(answer);
      await expect(sendTestMail(site.context, site.deps)).rejects.toThrow(message);
    }
  });

  it('asks for the test recipient before touching the site', async () => {
    const site = testSite({ status: 200, body: { sent: true } });
    site.context.config.MAIL_TEST_RECIPIENT_EMAIL =
      'REPLACE_WITH_YOUR_RESEND_SIGNUP_EMAIL@example.com';
    await expect(sendTestMail(site.context, site.deps)).rejects.toThrow(
      /MAIL_TEST_RECIPIENT_EMAIL/,
    );
    expect(site.queries).toEqual([]);
    expect(maskEmail('someone@shop.example')).toBe('s***@shop.example');
  });
});
