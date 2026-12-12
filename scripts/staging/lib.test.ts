import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  classifyCloudflareToken,
  classifyResendKey,
  cloudflareTokenUrl,
  corsRules,
  isPlaceholder,
  isWorkerName,
  maskSecrets,
  parseArguments,
  readStaging,
  resendOwnerEmail,
  testMailFrom,
  writeStaging,
} from './lib.mjs';

const config = `{
  // "env": { "staging": { "name": "comment" } }
  "name": "top",
  "env": {
    "local": { "name": "local-shop" },
    "staging": {
      "name": "course-shop-staging", // "name": "in a comment"
      "run": ["name", "/api/*"],
      "vars": { "APP_NAME": "REPLACE_WITH_SHOP_NAME", "PUBLIC_APP_URL": "https://a.b/{c}" },
      "d1_databases": [{ "binding": "DB", "database_id": "REPLACE_ME" }],
    },
    "production": { "name": "course-shop-production", "vars": { "APP_NAME": "REAL" } },
  },
}
`;

describe('wrangler.jsonc staging values', () => {
  it('reads only the staging environment, past comments and arrays', () => {
    expect(readStaging(config)).toMatchObject({
      name: 'course-shop-staging',
      APP_NAME: 'REPLACE_WITH_SHOP_NAME',
      PUBLIC_APP_URL: 'https://a.b/{c}',
      database_id: 'REPLACE_ME',
      MAIL_FROM: '',
    });
  });

  it('changes a value in place and nothing else, with either line ending', () => {
    for (const text of [config, config.replaceAll('\n', '\r\n')]) {
      const next = writeStaging(text, { APP_NAME: 'ร้าน "มะลิ"', database_id: 'id-1' });
      expect(readStaging(next)).toMatchObject({ APP_NAME: 'ร้าน "มะลิ"', database_id: 'id-1' });
      expect(
        writeStaging(next, { APP_NAME: 'REPLACE_WITH_SHOP_NAME', database_id: 'REPLACE_ME' }),
      ).toBe(text);
    }
    expect(() => writeStaging(config, { MAIL_FROM: 'x' })).toThrow('MAIL_FROM');
  });

  it('finds every setting it needs in the file the template ships', () => {
    const shipped = readFileSync(
      new URL('../../apps/worker/wrangler.jsonc', import.meta.url),
      'utf8',
    );
    expect(Object.entries(readStaging(shipped)).filter(([, value]) => !value)).toEqual([]);
  });
});

describe('names and addresses', () => {
  it('accepts only names that work in a workers.dev address', () => {
    expect(['mali-cake', 'a', 'shop2'].every(isWorkerName)).toBe(true);
    expect(['', 'Mali', '-a', 'a-', 'a_b', 'ร้าน', 'a'.repeat(41)].some(isWorkerName)).toBe(false);
  });

  it('makes a sender line that mail servers accept', () => {
    expect(testMailFrom('Mali Cake')).toBe('Mali Cake <onboarding@resend.dev>');
    expect(testMailFrom('A "B" <x@y>, C')).toBe('A B x y C <onboarding@resend.dev>');
    expect(isPlaceholder(testMailFrom(''))).toBe(false);
  });

  it('opens the Cloudflare token page with the R2 permission already chosen', () => {
    const url = new URL(cloudflareTokenUrl('acc1', 'mali-cake'));
    expect(url.origin + url.pathname).toBe('https://dash.cloudflare.com/profile/api-tokens');
    expect(JSON.parse(url.searchParams.get('permissionGroupKeys')!)).toEqual([
      { key: 'workers_r2', type: 'edit' },
    ]);
    expect(url.searchParams.get('accountId')).toBe('acc1');
    expect(url.search).not.toContain('+');
  });

  it('lets only this shop upload', () => {
    const rules = { rules: [{ allowed: { origins: ['https://REPLACE'], methods: ['PUT'] } }] };
    expect(corsRules(rules, 'https://a.b').rules[0].allowed).toEqual({
      origins: ['https://a.b'],
      methods: ['PUT'],
    });
    expect(rules.rules[0]!.allowed.origins).toEqual(['https://REPLACE']);
  });
});

describe('pasted values', () => {
  it('accepts a Cloudflare token and explains what else was pasted', () => {
    const token = `cfut_${'a1B2'.repeat(12)}`;
    expect(classifyCloudflareToken(` "${token}"\n`)).toEqual({ ok: true, value: token });
    expect(classifyCloudflareToken('a1B2-_c3'.repeat(5))).toMatchObject({ ok: true });
    for (const [value, hint] of [
      ['', 'Copy'],
      [undefined, 'Copy'],
      [`sk_test_${'a'.repeat(40)}`, 'Stripe'],
      [`re_${'a'.repeat(40)}`, 'Resend'],
      ['0'.repeat(32), 'Access Key'],
      ['0'.repeat(64), 'Access Key'],
      ['https://dash.cloudflare.com/profile', 'Copy'],
      ['short', 'Copy'],
    ]) {
      const result = classifyCloudflareToken(value);
      expect(result.ok).toBe(false);
      expect((result as { message: string }).message).toContain(hint);
    }
  });

  it('accepts only Resend keys', () => {
    expect(classifyResendKey(`re_${'aB3_'.repeat(8)}`)).toMatchObject({ ok: true });
    expect(classifyResendKey('re_short').ok).toBe(false);
    expect(classifyResendKey(`sk_test_${'a'.repeat(30)}`).ok).toBe(false);
  });

  it("reads the account's own address from Resend's refusal", () => {
    const refusal = (address: string) =>
      `You can only send testing emails to your own email address (${address}). To send emails to other recipients, please verify a domain at resend.com/domains.`;
    expect(resendOwnerEmail(refusal('Owner@Example.com'))).toBe('owner@example.com');
    expect(resendOwnerEmail(refusal('`owner@example.com`'))).toBe('owner@example.com');
    expect(resendOwnerEmail('The example.com domain is not verified.')).toBeNull();
    expect(resendOwnerEmail(undefined)).toBeNull();
  });

  it('hides credentials in command output', () => {
    const masked = maskSecrets(
      `Bearer abc.def sk_test_${'a'.repeat(20)} whsec_${'b'.repeat(20)} re_${'c'.repeat(20)} cfut_${'d'.repeat(20)} ${'0'.repeat(64)}`,
    );
    expect(masked).not.toMatch(/abc\.def|a{20}|b{20}|c{20}|d{20}|0{64}/);
  });
});

describe('parseArguments', () => {
  const known = { flags: ['again'], values: ['yes'] };
  it('reads known options and refuses anything else', () => {
    expect(parseArguments(['--yes', 'https://a.b', '--again'], known)).toEqual({
      yes: 'https://a.b',
      again: true,
    });
    expect(() => parseArguments(['--yes'], known)).toThrow();
    expect(() => parseArguments(['--production'], known)).toThrow('--production');
  });
});
