import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  STRIPE_API_KEYS_URL,
  WEBHOOK_EVENTS,
  chromeCandidates,
  classifyKey,
  isWebhookSecret,
  maskSecrets,
  ownShopName,
  readDevVar,
  stripeCliCandidates,
  stripeTestReady,
  upsertDevVars,
  workerDevPort,
} from './lib.mjs';

// Fixture values only: none of these is a real key.
const testKey = `sk_test_${'a1B2c3D4'.repeat(4)}`;
const restrictedTestKey = `rk_test_${'Z9y8X7w6'.repeat(4)}`;
const webhookSecret = `whsec_${'f1x7ur3'.repeat(4)}`;

describe('classifyKey', () => {
  it('accepts test secret and restricted keys, trimmed and unquoted', () => {
    expect(classifyKey(testKey)).toEqual({ ok: true, key: testKey });
    expect(classifyKey(`  "${testKey}"\n`)).toEqual({ ok: true, key: testKey });
    expect(classifyKey(restrictedTestKey)).toEqual({ ok: true, key: restrictedTestKey });
  });

  it.each([
    ['', 'EMPTY'],
    [undefined, 'EMPTY'],
    [`sk_live_${'a'.repeat(30)}`, 'LIVE_KEY'],
    [`rk_live_${'a'.repeat(30)}`, 'LIVE_KEY'],
    [`pk_test_${'a'.repeat(30)}`, 'PUBLISHABLE_KEY'],
    [webhookSecret, 'WEBHOOK_SECRET'],
    ['sk_test_short', 'NOT_A_KEY'],
    ['hello', 'NOT_A_KEY'],
  ])('refuses %j with a Thai explanation', (value, reason) => {
    const result = classifyKey(value);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe(reason);
      expect(result.message).toMatch(/[฀-๿]/);
    }
  });
});

describe('.dev.vars editing', () => {
  const example = [
    '# comment stays',
    'BETTER_AUTH_SECRET="keep-me"',
    'STRIPE_SECRET_KEY=""',
    'STRIPE_WEBHOOK_SECRET=""',
    'R2_ACCESS_KEY_ID=""',
    '',
  ].join('\n');

  it('replaces existing lines in place and keeps everything else', () => {
    const next = upsertDevVars(example, {
      STRIPE_SECRET_KEY: testKey,
      STRIPE_WEBHOOK_SECRET: webhookSecret,
    });
    expect(next.split('\n')).toEqual([
      '# comment stays',
      'BETTER_AUTH_SECRET="keep-me"',
      `STRIPE_SECRET_KEY="${testKey}"`,
      `STRIPE_WEBHOOK_SECRET="${webhookSecret}"`,
      'R2_ACCESS_KEY_ID=""',
      '',
    ]);
    expect(readDevVar(next, 'STRIPE_SECRET_KEY')).toBe(testKey);
    expect(readDevVar(next, 'BETTER_AUTH_SECRET')).toBe('keep-me');
  });

  it('adds missing lines at the end and keeps Windows line endings', () => {
    const next = upsertDevVars('A="1"\r\n\r\n', { STRIPE_SECRET_KEY: testKey });
    expect(next).toBe(`A="1"\r\nSTRIPE_SECRET_KEY="${testKey}"\r\n`);
  });

  it('starts an empty file', () => {
    expect(upsertDevVars('', { STRIPE_WEBHOOK_SECRET: webhookSecret })).toBe(
      `STRIPE_WEBHOOK_SECRET="${webhookSecret}"\n`,
    );
  });

  it('is ready only with both a test key and a webhook secret', () => {
    expect(stripeTestReady(example)).toBe(false);
    expect(stripeTestReady(upsertDevVars(example, { STRIPE_SECRET_KEY: testKey }))).toBe(false);
    expect(
      stripeTestReady(
        upsertDevVars(example, {
          STRIPE_SECRET_KEY: testKey,
          STRIPE_WEBHOOK_SECRET: webhookSecret,
        }),
      ),
    ).toBe(true);
    expect(
      stripeTestReady(
        upsertDevVars(example, {
          STRIPE_SECRET_KEY: `sk_live_${'a'.repeat(30)}`,
          STRIPE_WEBHOOK_SECRET: webhookSecret,
        }),
      ),
    ).toBe(false);
    expect(isWebhookSecret('whsec_')).toBe(false);
  });
});

describe('output and settings', () => {
  it('masks every Stripe secret in CLI output', () => {
    const line = `Ready! Your webhook signing secret is ${webhookSecret} (key ${testKey}, ${restrictedTestKey})`;
    const masked = maskSecrets(line);
    expect(masked).not.toContain(webhookSecret);
    expect(masked).not.toContain(testKey);
    expect(masked).not.toContain(restrictedTestKey);
    expect(masked).toContain('whsec_••••');
    expect(masked).toContain('sk_test_••••');
    expect(maskSecrets('--> checkout.session.completed [evt_1Abc]')).toBe(
      '--> checkout.session.completed [evt_1Abc]',
    );
  });

  it('forwards to the port pnpm dev gives the worker', () => {
    const workerPackage = JSON.parse(
      readFileSync(new URL('../../apps/worker/package.json', import.meta.url), 'utf8'),
    );
    expect(workerDevPort(workerPackage)).toBe(8787);
    expect(workerDevPort({ scripts: { dev: 'wrangler dev --port 8797' } })).toBe(8797);
    expect(workerDevPort(null)).toBe(8787);
  });

  it('forwards exactly the events the worker handles', () => {
    const routes = readFileSync(
      new URL('../../apps/worker/src/payments/routes.ts', import.meta.url),
      'utf8',
    );
    for (const event of WEBHOOK_EVENTS) expect(routes).toContain(`'${event}'`);
  });

  it('runs the webhook forwarder with pnpm dev', () => {
    const rootPackage = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    );
    expect(rootPackage.scripts.dev).toContain('node scripts/stripe/listen.mjs');
    expect(rootPackage.scripts['stripe:connect']).toBe('node scripts/stripe/connect.mjs');
  });
});

describe('the shop name on the connect page', () => {
  const template = readFileSync(
    new URL('../../apps/worker/wrangler.jsonc', import.meta.url),
    'utf8',
  );
  const named = (name: string) =>
    `{ "env": { "local": { "vars": { "APP_NAME": "Local" } }, "staging": { "vars": { "APP_NAME": ${JSON.stringify(name)} } } } }`;

  it('reads the name the owner gave the test site', () => {
    expect(ownShopName(named('Mali Cake'))).toBe('Mali Cake');
    expect(ownShopName(named('Mali "Home" Cake'))).toBe('Mali "Home" Cake');
  });

  it('shows no name, rather than a sample one, until the owner gives it', () => {
    expect(ownShopName(named('REPLACE_WITH_SHOP_NAME'))).toBe('');
    expect(ownShopName('not a config')).toBe('');
  });

  it('finds the name in the real worker config', () => {
    const staging = template.indexOf('"staging": {');
    const ownConfig =
      template.slice(0, staging) +
      template.slice(staging).replace(/"APP_NAME": "[^"]*"/, '"APP_NAME": "Mali Cake"');
    expect(ownShopName(ownConfig)).toBe('Mali Cake');
  });
});

describe('opening pages and finding the Stripe CLI', () => {
  it('sends the student to the test-mode API keys page', () => {
    expect(STRIPE_API_KEYS_URL).toBe('https://dashboard.stripe.com/test/apikeys');
  });

  it('finds a CLI that winget just installed, which running programs cannot see on PATH', () => {
    const local = 'C:\\Users\\student\\AppData\\Local';
    expect(
      stripeCliCandidates('win32', { LOCALAPPDATA: local }, [
        'Git.Git_8wekyb3d8bbwe',
        'Stripe.StripeCli_Microsoft.Winget.Source_8wekyb3d8bbwe',
      ]),
    ).toEqual([
      'stripe',
      `${local}\\Microsoft\\WinGet\\Links\\stripe.exe`,
      `${local}\\Microsoft\\WinGet\\Packages\\Stripe.StripeCli_Microsoft.Winget.Source_8wekyb3d8bbwe\\stripe.exe`,
    ]);
    expect(stripeCliCandidates('linux', {})[0]).toBe('stripe');
  });

  it("finds a Mac's CLI from Stripe's installer or Homebrew, on Apple and Intel chips", () => {
    expect(stripeCliCandidates('darwin', { HOME: '/Users/student' })).toEqual([
      'stripe',
      '/Users/student/.stripe/bin/stripe',
      '/opt/homebrew/bin/stripe',
      '/usr/local/bin/stripe',
    ]);
  });

  it('prefers Chrome, where the student is signed in to Stripe', () => {
    expect(
      chromeCandidates('win32', { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\L' }),
    ).toEqual([
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\L\\Google\\Chrome\\Application\\chrome.exe',
    ]);
    expect(chromeCandidates('darwin', {})).toEqual(['/Applications/Google Chrome.app']);
    expect(chromeCandidates('darwin', { HOME: '/Users/student' })).toEqual([
      '/Applications/Google Chrome.app',
      '/Users/student/Applications/Google Chrome.app',
    ]);
    expect(chromeCandidates('linux', {})).toEqual([]);
  });
});
