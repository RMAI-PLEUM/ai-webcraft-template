import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  classifyLiveKey,
  cloudflareTokenUrl,
  domainName,
  planDnsRecords,
  readDomainRoutes,
  readSettings,
  recordHost,
  websiteRecords,
  writeDomainRoute,
  writeSettings,
  zoneOf,
} from '../staging/lib.mjs';

const config = `{
  "env": {
    "staging": { "name": "test", "routes": [{ "pattern": "test.example" }] },
    "production": {
      "name": "shop",
      // Custom domain: uncomment after the zone is active.
      // "routes": [{ "pattern": "learn.your-domain.com", "custom_domain": true }],
      "vars": { "routes": "not this one", "APP_NAME": "Shop" },
    },
  },
}
`;
const line = (host: string) => `"routes": [{ "pattern": "${host}", "custom_domain": true }],`;

describe('the domain in wrangler.jsonc', () => {
  it('fills in the commented line, with either line ending, and nothing else', () => {
    for (const eol of ['\n', '\r\n']) {
      const text = config.replaceAll('\n', eol);
      const next = writeDomainRoute(text, 'shop.example');
      const before = text.split(eol);
      expect(next.split(eol).filter((row, index) => row !== before[index])).toEqual([
        `      ${line('shop.example')}`,
      ]);
      expect(writeDomainRoute(next, 'shop.example')).toBe(next);
    }
  });

  it('keeps a list that already has the domain, replaces another, adds one when none is there', () => {
    const own = config.replace(
      /\/\/ "routes".*/,
      '"routes": [\n        { "pattern": "shop.example", "custom_domain": true },\n        { "pattern": "www.shop.example", "custom_domain": true },\n      ],',
    );
    expect(writeDomainRoute(own, 'www.shop.example')).toBe(own);
    const moved = writeDomainRoute(own, 'new.example');
    expect(moved).toContain(line('new.example'));
    expect(moved).not.toContain('www.shop.example');

    const zoned =
      '"routes": [{ "pattern": "learn.shop.example", "zone_name": "shop.example", "custom_domain": true }, "shop.example/*"],';
    const other = config.replace(/\/\/ "routes".*/, zoned);
    expect(readDomainRoutes(other)).toEqual([
      { pattern: 'learn.shop.example', custom: true },
      { pattern: 'shop.example/*', custom: false },
    ]);
    expect(writeDomainRoute(other, 'shop.example')).toContain(line('shop.example'));
    expect(readDomainRoutes(config)).toEqual([]);

    const none = writeDomainRoute(config.replace(/ *\/\/ "routes".*\n/, ''), 'shop.example');
    expect(none).toContain(line('shop.example'));
    for (const text of [moved, none]) {
      expect(text).toContain('"pattern": "test.example"');
      expect(readSettings(text, 'production')).toMatchObject({ name: 'shop', APP_NAME: 'Shop' });
    }
  });

  it('finds every setting the real shop needs in the file the template ships', () => {
    const shipped = readFileSync(
      new URL('../../apps/worker/wrangler.jsonc', import.meta.url),
      'utf8',
    );
    const { MAIL_TEST_RECIPIENT_EMAIL, ...values } = readSettings(shipped, 'production');
    expect(MAIL_TEST_RECIPIENT_EMAIL).toBe('');
    expect(Object.values(values).every(Boolean)).toBe(true);
    expect(writeSettings(shipped, 'production', values)).toBe(shipped);
  });
});

describe('domains and DNS records', () => {
  it('reads a domain the way people write it', () => {
    expect(domainName('https://Shop.Example/')).toBe('shop.example');
    expect(domainName(' learn.shop.co.th ')).toBe('learn.shop.co.th');
    for (const bad of [
      '',
      'shop',
      'shop.example/course',
      'shop.example:8080',
      '192.0.2.1',
      'a b.c',
    ])
      expect(domainName(bad)).toBe('');
  });

  it('finds the zone of a host name', () => {
    const zones = [{ name: 'shop.example' }, { name: 'my.shop.example' }, { name: 'op.example' }];
    expect(zoneOf('a.my.shop.example', zones)?.name).toBe('my.shop.example');
    expect(zoneOf('shop.example', zones)?.name).toBe('shop.example');
    expect(zoneOf('myshop.example', zones)).toBeNull();
  });

  it("understands Resend's record names however they are written", () => {
    for (const name of ['send.mail', 'send', 'send.mail.shop.example.'])
      expect(recordHost(name, 'mail.shop.example', 'shop.example')).toBe('send.mail.shop.example');
    for (const name of ['send.mail', 'send.mail.shop', 'send', 'send.mail.shop.co.th'])
      expect(recordHost(name, 'mail.shop.co.th', 'shop.co.th')).toBe('send.mail.shop.co.th');
    expect(recordHost('resend._domainkey.mail', 'mail.shop.example', 'shop.example')).toBe(
      'resend._domainkey.mail.shop.example',
    );
  });

  it('adds what is missing and never replaces what is there', () => {
    const name = 'send.mail.shop.example';
    const spf = { type: 'TXT', name, content: '"v=spf1 include:amazonses.com ~all"' };
    const mx = { type: 'MX', name, content: 'feedback.example' };
    const same = [{ ...spf, content: 'v=spf1 include:amazonses.com ~all' }];
    expect(planDnsRecords([spf, mx], same)).toEqual({ missing: [mx], conflicts: [] });
    const cname = { type: 'CNAME', name, content: 'elsewhere.example' };
    expect(planDnsRecords([spf], [cname]).conflicts).toEqual([cname]);
    expect(planDnsRecords([cname], same).conflicts).toEqual(same);
    expect(planDnsRecords([cname], [{ ...cname, content: 'Elsewhere.example.' }]).missing).toEqual(
      [],
    );
    const split = { ...spf, content: '"v=spf1 include:" "amazonses.com ~all"' };
    expect(planDnsRecords([spf], [split]).missing).toEqual([]);
  });

  it('sees a website on the exact host name only', () => {
    const records = [
      { type: 'A', name: 'shop.example', content: '192.0.2.1' },
      { type: 'TXT', name: 'learn.shop.example', content: '"x"' },
      { type: 'MX', name: 'shop.example', content: 'mx.example' },
    ];
    expect(websiteRecords('shop.example', records)).toHaveLength(1);
    expect(websiteRecords('learn.shop.example', records)).toEqual([]);
  });
});

describe('keys of the real shop', () => {
  it('asks Cloudflare for clip storage and DNS, and nothing else', () => {
    const url = new URL(cloudflareTokenUrl('acc', 'shop', { dns: true }));
    expect(JSON.parse(url.searchParams.get('permissionGroupKeys')!)).toEqual([
      { key: 'workers_r2', type: 'edit' },
      { key: 'dns', type: 'edit' },
    ]);
  });

  it('accepts only a complete live key', () => {
    const tail = 'a'.repeat(24);
    expect(classifyLiveKey(` sk_live_${tail}\n`)).toMatchObject({ ok: true, restricted: false });
    expect(classifyLiveKey(`rk_live_${tail}`)).toMatchObject({ ok: true, restricted: true });
    for (const bad of ['', `sk_test_${tail}`, `pk_live_${tail}`, `whsec_${tail}`, 'sk_live_...ab'])
      expect(classifyLiveKey(bad).ok).toBe(false);
  });
});
