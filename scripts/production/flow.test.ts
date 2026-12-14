import { describe, expect, it } from 'vitest';

import {
  ADDRESS,
  CLOUDFLARE_TOKEN,
  DOMAIN,
  OWNER,
  RESEND_KEY,
  STRIPE_KEY,
  WRANGLER_TOKEN,
  allowInResend,
  fakeWorld,
  named,
  owner,
} from '../staging/fake-world';
import { readSettings, writeSettings, writeStaging } from '../staging/lib.mjs';
import { runProduction } from './setup.mjs';
import { runLiveStripe } from './stripe.mjs';

const SHOP = `https://${DOMAIN}`;
const LIVE_KEY = `sk_live_${'f1xtur3K'.repeat(4)}`;

// The test site is online already; the real shop is still the template.
const ready = writeStaging(named, {
  MAIL_TEST_RECIPIENT_EMAIL: OWNER,
  PUBLIC_APP_URL: ADDRESS,
  R2_ACCOUNT_ID: 'acc0fixture',
  TURNSTILE_SITE_KEY: '0x4staging',
  database_id: 'db-staging',
});

function realShop(config = ready) {
  const world = fakeWorld(config, { address: SHOP, worker: 'course-shop-production' });
  world.zones.push({ id: 'zone-fixture', name: DOMAIN, status: 'active' });
  return world;
}
type World = ReturnType<typeof realShop>;

/** Run the command while an owner does whatever the page asks for. */
async function open(
  world: World,
  args: string[] = ['--yes', SHOP],
  visitor?: (page: ReturnType<typeof owner>, url: string) => Promise<void>,
) {
  let visiting: Promise<unknown> = Promise.resolve();
  const running = runProduction(args, {
    ...world.deps,
    openBrowser: (url: string) => {
      const page = owner(url);
      visiting = (async () => {
        if (visitor) return visitor(page, url);
        const view = async () => (await page.state().catch(() => ({ view: 'closed' }))).view;
        if ((await view()) === 'r2') await page.post('r2', CLOUDFLARE_TOKEN);
        if ((await view()) === 'resend') await allowInResend(page, url);
        while (['work', 'resend'].includes(await view()));
      })();
    },
  });
  await running;
  await visiting;
}

const production = (world: World) => readSettings(world.config, 'production');
const changes = (world: World) => world.calls.filter(({ method }) => method !== 'GET');

describe('pnpm production:setup', () => {
  it('asks for a domain first and says which ones can be used', async () => {
    const world = realShop();
    world.zones.push({
      id: 'zone-2',
      name: 'other.example',
      status: 'pending',
      name_servers: ['ada.ns.example', 'bob.ns.example'],
    });
    await expect(runProduction([], world.deps)).rejects.toMatchObject({
      exit: 9,
      message: expect.stringMatching(/mali-cake\.example {2}พร้อมใช้[\s\S]*ada\.ns\.example/),
    });
    await expect(runProduction(['--domain', 'other.example'], world.deps)).rejects.toMatchObject({
      exit: 9,
    });
    await expect(
      runProduction(['--yes', 'https://not-mine.example'], world.deps),
    ).rejects.toMatchObject({ exit: 9 });
    expect(changes(world)).toEqual([]);
    expect(world.config).toBe(ready);
  });

  it('shows domain, sender and owner before anything is changed', async () => {
    const world = realShop();
    await runProduction(['--domain', DOMAIN], world.deps);
    const plan = world.logs.join('\n');
    for (const part of [SHOP, `hello@mail.${DOMAIN}`, OWNER, `--yes ${SHOP} --owner ${OWNER}`])
      expect(plan).toContain(part);
    expect(changes(world)).toEqual([]);
    expect(world.commands.map(([command]) => command)).toEqual(['whoami']);
    expect(world.config).toBe(ready);
  });

  it("says what is still the sample shop, and nothing once it is the owner's own", async () => {
    const world = realShop();
    world.shop = {
      instructor: { name: 'พิม ทำเป็น' },
      courses: { bread: { poster: '/sample/covers/a.webp', cover: '/brand/mine.webp' } },
      legal: { contactEmail: 'support@example.com' },
    };
    await runProduction(['--domain', DOMAIN], world.deps);
    expect(world.logs[0]).toMatch(/พิม ทำเป็น[\s\S]*ตัวอย่าง 1 ภาพ/);
    expect(world.logs[0]).toContain('support@example.com');

    const own = realShop();
    await runProduction(['--domain', DOMAIN], own.deps);
    expect(own.logs.join('\n')).not.toContain('ของตัวอย่าง');
  });

  it('opens the real shop from one paste and one Allow', async () => {
    const world = realShop();
    world.dns.push({ type: 'MX', name: DOMAIN, content: 'mx.mailbox.example' });
    await open(world);

    expect(production(world)).toMatchObject({
      APP_NAME: 'Mali Cake',
      MAIL_FROM: `Mali Cake <hello@mail.${DOMAIN}>`,
      PUBLIC_APP_URL: SHOP,
      R2_ACCOUNT_ID: 'acc0fixture',
      TURNSTILE_SITE_KEY: '0x4fixture',
      database_id: 'db-fixture',
    });
    expect(world.config).toContain(
      `"routes": [{ "pattern": "${DOMAIN}", "custom_domain": true }],`,
    );
    expect(world.domains.get(DOMAIN)).toBe('course-shop-production');
    expect([...world.buckets.keys()]).toEqual([
      'course-shop-production-media-master',
      'course-shop-production-media-delivery',
      'course-shop-production-media-files',
    ]);
    expect(JSON.stringify([...world.buckets.values()])).toContain(SHOP);
    expect(world.widgets.get('0x4fixture')!.domains).toEqual([DOMAIN]);

    // The mailbox the owner already had stays; Resend's three records are added beside it.
    expect(world.dns.map(({ type, name, content }) => [type, name, content])).toEqual([
      ['MX', DOMAIN, 'mx.mailbox.example'],
      ['TXT', `resend._domainkey.mail.${DOMAIN}`, '"p=MIGfixture"'],
      ['MX', `send.mail.${DOMAIN}`, 'feedback-smtp.ap-northeast-1.amazonses.com'],
      ['TXT', `send.mail.${DOMAIN}`, '"v=spf1 include:amazonses.com ~all"'],
    ]);
    expect(world.secrets).toMatchObject({
      R2_ACCESS_KEY_ID: 'token-id-fixture',
      RESEND_API_KEY: RESEND_KEY,
      TURNSTILE_SECRET_KEY: 'turnstile-fixture',
    });
    expect(world.sent).toEqual([OWNER]);
    expect(world.mailTo).toBe(OWNER);
    expect(world.revoked).toBe(1);

    const deploys = world.commands.filter(([command]) => command === 'deploy');
    expect(deploys).toHaveLength(2);
    expect(deploys[1]).toEqual(['deploy', '--env', 'production']);
    expect(world.logs.at(-1)).toContain('production:stripe');
  });

  it('never touches the test site and never shows a secret', async () => {
    const world = realShop();
    await open(world);
    expect(readSettings(world.config, 'staging')).toEqual(readSettings(ready, 'staging'));
    for (const command of world.commands)
      if (command.includes('--env'))
        expect(command[command.indexOf('--env') + 1]).toBe('production');
    expect(JSON.stringify([world.calls, world.commands])).not.toMatch(
      /course-shop-staging|db-staging|0x4staging/,
    );
    const visible = [world.logs.join('\n'), JSON.stringify(world.commands), world.config].join();
    const hidden = [CLOUDFLARE_TOKEN, WRANGLER_TOKEN, 'access-fixture', 'refresh-fixture'];
    for (const secret of [...hidden, ...Object.values(world.secrets!)])
      if (secret !== 'token-id-fixture') expect(visible).not.toContain(secret);
  });

  it('refuses a domain that already shows a website, before and after the paste', async () => {
    const world = realShop();
    world.dns.push({ type: 'A', name: DOMAIN, content: '192.0.2.1' });
    let answer = { message: '' };
    await open(world, ['--yes', SHOP], async (page, url) => {
      answer = await page.post('r2', CLOUDFLARE_TOKEN);
      expect((await page.state()).view).toBe('r2');
      expect(world.dns).toHaveLength(1);
      expect(world.commands.some(([command]) => command === 'deploy')).toBe(false);
      // The owner removes the old record in Cloudflare and presses the button again.
      world.dns.length = 0;
      await page.post('r2', CLOUDFLARE_TOKEN);
      await allowInResend(page, url);
      while (['work', 'resend'].includes((await page.state().catch(() => ({}))).view));
    });
    expect(answer.message).toContain('192.0.2.1');

    const late = realShop();
    const build = late.deps.project.buildShop;
    late.deps.project.buildShop = async () => {
      late.dns.push({ type: 'CNAME', name: DOMAIN, content: 'elsewhere.example' });
      return build();
    };
    await expect(open(late)).rejects.toMatchObject({ exit: 6 });
    expect(late.commands.some(([command]) => command === 'deploy')).toBe(false);
    expect(late.config).not.toMatch(/^ *"routes"/m);
  });

  it('refuses a domain that another project in the account uses', async () => {
    const world = realShop();
    world.domains.set(DOMAIN, 'another-project');
    await expect(open(world)).rejects.toMatchObject({ exit: 6 });
    expect(changes(world)).toEqual([]);
  });

  it('adds none of the email records when one name is already used', async () => {
    const world = realShop();
    const taken = { type: 'MX', name: `send.mail.${DOMAIN}`, content: 'mx.other.example' };
    world.dns.push(taken);
    await open(world, ['--yes', SHOP], async (page, url) => {
      await page.post('r2', CLOUDFLARE_TOKEN);
      await allowInResend(page, url);
      const state = await page.state();
      expect(state.view).toBe('resend');
      expect(state.message).toContain('mx.other.example');
      expect(world.dns).toEqual([taken]);
      expect(world.revoked).toBe(1);
      // The by-hand way out still checks that customers would get the email.
      expect((await page.post('resend-key', RESEND_KEY)).message).toContain('Verified');
      world.resendDomains[0]!.status = 'verified';
      expect((await page.post('resend-key', RESEND_KEY)).state.view).toBe('work');
      while ((await page.state().catch(() => ({}))).view === 'work');
    });
    expect(production(world).MAIL_FROM).toContain(`hello@mail.${DOMAIN}`);
  });

  it('refuses a token that cannot look after the domain', async () => {
    const world = realShop();
    world.tokenSeesDns = false;
    await open(world, ['--yes', SHOP], async (page, url) => {
      expect((await page.post('r2', CLOUDFLARE_TOKEN)).message).toContain('DNS');
      world.tokenSeesDns = true;
      await page.post('r2', CLOUDFLARE_TOKEN);
      await allowInResend(page, url);
      while (['work', 'resend'].includes((await page.state().catch(() => ({}))).view));
    });
  });

  it('stops when the email domain takes too long, and continues from there', async () => {
    const world = realShop();
    world.verifyAfter = Infinity;
    await expect(open(world)).rejects.toMatchObject({ exit: 4 });
    expect(world.refreshed).toBeGreaterThan(0);
    expect(world.revoked).toBe(1);
    expect(world.secrets!.RESEND_API_KEY).toBeUndefined();
    expect(world.commands.some(([command]) => command === 'deploy')).toBe(false);

    const secret = world.secrets!.BETTER_AUTH_SECRET;
    world.verifyAfter = 1;
    await open(world);
    expect(world.dns).toHaveLength(3);
    expect(world.resendDomains).toHaveLength(1);
    expect(world.databases).toHaveLength(1);
    expect(world.secrets!.BETTER_AUTH_SECRET).toBe(secret);

    // A finished shop asks for nothing and only puts the current version online.
    world.owner = { role: 'super_admin', status: 'ACTIVE', email: OWNER };
    world.commands = [];
    const { config } = world;
    await open(world);
    expect(world.config).toBe(config);
    expect(world.commands.filter(([command]) => command === 'secret')).toEqual([]);
    expect(world.commands.at(-1)).toEqual(['deploy', '--env', 'production']);
  });

  it('emails the owner even while the new domain has not reached this computer', async () => {
    const world = realShop();
    world.closedFor = 60;
    await open(world);
    expect(world.mail).toBe('SENT');

    const slow = realShop();
    slow.closedFor = Infinity;
    await expect(open(slow)).rejects.toMatchObject({ exit: 4 });
    expect(slow.mail).toBe('SENT');
    expect(slow.commands.at(-1)).toEqual(['deploy', '--env', 'production']);
  });

  it('lets the owner choose another domain until the shop is open, not after', async () => {
    const world = realShop(
      writeSettings(ready, 'production', { PUBLIC_APP_URL: 'https://old.mali-cake.example' }),
    );
    await open(world);
    expect(production(world).PUBLIC_APP_URL).toBe(SHOP);
    await expect(open(world, ['--yes', `https://learn.${DOMAIN}`])).rejects.toMatchObject({
      exit: 6,
    });
  });

  it('needs an email for the owner and names that differ from the test site', async () => {
    const unknown = realShop(
      writeStaging(ready, { MAIL_TEST_RECIPIENT_EMAIL: 'REPLACE_WITH_EMAIL@example.com' }),
    );
    await expect(open(unknown)).rejects.toMatchObject({ exit: 10 });
    await open(unknown, ['--yes', SHOP, '--owner', 'boss@mali-cake.example']);
    expect(unknown.mailTo).toBe('boss@mali-cake.example');

    const shared = realShop(
      writeSettings(ready, 'production', { database_name: 'course-shop-staging' }),
    );
    await expect(open(shared)).rejects.toMatchObject({ exit: 6 });
  });
});

describe('pnpm production:setup leaves what is already there alone', () => {
  const settings = (values: Record<string, string>) => writeSettings(ready, 'production', values);

  it('never moves a shop that is open at another address', async () => {
    const old = 'https://course-shop-production.sample-shop.workers.dev';
    const answering = realShop(settings({ PUBLIC_APP_URL: old }));
    answering.alsoOpen.add(old);
    const owned = realShop(settings({ PUBLIC_APP_URL: old, database_id: 'db-fixture' }));
    owned.databases.push({ uuid: 'db-fixture', name: 'course-shop-production', num_tables: 40 });
    owned.owner = { role: 'super_admin', status: 'ACTIVE', email: OWNER };
    for (const world of [answering, owned]) {
      const { config } = world;
      await expect(open(world)).rejects.toMatchObject({
        exit: 6,
        message: expect.stringContaining('workers.dev'),
      });
      expect(changes(world).filter(({ url }) => !url.pathname.endsWith('/query'))).toEqual([]);
      expect(world.config).toBe(config);
    }
  });

  it("refuses another shop's clip storage before anything is made", async () => {
    const world = realShop();
    const rules = [{ allowed: { origins: ['https://first-shop.example'] } }];
    world.buckets.set('course-shop-production-media-files', { rules });
    await expect(open(world)).rejects.toMatchObject({
      exit: 6,
      message: expect.stringContaining('first-shop.example'),
    });
    expect(changes(world)).toEqual([]);
    expect(world.config).toBe(ready);

    // Made by hand for this shop: no rule yet, or the rule of this address.
    world.buckets.set('course-shop-production-media-files', null);
    world.buckets.set('course-shop-production-media-master', {
      rules: [{ allowed: { origins: [SHOP] } }],
    });
    await open(world);
    expect(JSON.stringify([...world.buckets.values()]).split(SHOP)).toHaveLength(4);
  });

  it('brings the bot check to the new domain even after a stop in between', async () => {
    const world = realShop(
      settings({ PUBLIC_APP_URL: `https://learn.${DOMAIN}`, TURNSTILE_SITE_KEY: '0x4fixture' }),
    );
    world.widgets.set('0x4fixture', {
      sitekey: '0x4fixture',
      secret: 'turnstile-fixture',
      domains: [`learn.${DOMAIN}`],
    });
    world.secrets = { TURNSTILE_SECRET_KEY: 'turnstile-fixture' };
    world.failOnce.add('GET r2/buckets/course-shop-production-media-master');
    await expect(open(world)).rejects.toThrow();
    expect(production(world).PUBLIC_APP_URL).toBe(SHOP);
    await open(world);
    expect(world.widgets.get('0x4fixture')!.domains).toContain(DOMAIN);
  });

  it('refuses addresses in wrangler.jsonc that nobody checked', async () => {
    const at = ready.indexOf('"production": {');
    const routes = (list: string) =>
      ready.slice(0, at) + ready.slice(at).replace(/\/\/ "routes": .*$/m, `"routes": ${list},`);
    const other = `{ "pattern": "learn.${DOMAIN}", "zone_name": "${DOMAIN}", "custom_domain": true }`;
    const own = `{ "pattern": "${DOMAIN}", "custom_domain": true }`;
    for (const list of [`[${other}]`, `[${own}, ${other}]`, `["${DOMAIN}/*"]`]) {
      const world = realShop(routes(list));
      expect(world.config).not.toBe(ready);
      await expect(open(world)).rejects.toMatchObject({ exit: 6 });
      expect(changes(world)).toEqual([]);
    }
    const connected = realShop(routes(`[${own}, ${other}]`));
    connected.domains.set(`learn.${DOMAIN}`, 'course-shop-production');
    await open(connected);
    expect(connected.config).toContain(other);
  });

  it('corrects a mistyped owner email until the owner has signed in', async () => {
    const world = realShop();
    await open(world, ['--yes', SHOP, '--owner', 'tpyo@mali-cake.example']);
    expect(world.mailTo).toBe('tpyo@mali-cake.example');

    world.logs = [];
    await runProduction(['--owner', OWNER], world.deps);
    expect(world.logs.join('\n')).toContain('แทน tpyo@mali-cake.example');
    expect(world.owner!.email).toBe('tpyo@mali-cake.example');

    await open(world, ['--yes', SHOP, '--owner', OWNER.toUpperCase()]);
    expect(world.closedLinks).toEqual(['tpyo@mali-cake.example']);
    expect(world.owner!.email).toBe(OWNER);
    expect(world.mailTo).toBe(OWNER);

    world.owner!.status = 'ACTIVE';
    await expect(
      open(world, ['--yes', SHOP, '--owner', 'other@mali-cake.example']),
    ).rejects.toMatchObject({ exit: 6, message: expect.stringContaining(OWNER) });
  });

  it('does not take a database that fails to answer for an empty one', async () => {
    const world = realShop();
    await open(world);
    world.databaseDown = true;
    world.commands = [];
    await expect(open(world)).rejects.toThrow('อ่านบัญชีเจ้าของร้าน');
    expect(world.commands.map(([command]) => command)).toEqual(['whoami']);
  });

  it('says which wildcard record stays, and goes on', async () => {
    const shop = `https://learn.${DOMAIN}`;
    const world = fakeWorld(ready, { address: shop, worker: 'course-shop-production' });
    world.zones.push({ id: 'zone-fixture', name: DOMAIN, status: 'active' });
    world.dns.push({ type: 'A', name: `*.${DOMAIN}`, content: '192.0.2.9' });
    await open(world, ['--yes', shop]);
    expect(world.logs.join('\n')).toContain(`*.${DOMAIN}`);
    expect(world.domains.get(`learn.${DOMAIN}`)).toBe('course-shop-production');
  });

  it('accepts an email domain that can send but not receive', async () => {
    const world = realShop();
    const record = (name: string, status: string) => ({
      record: name,
      type: 'TXT',
      name: 'send.mail',
      value: 'v=x',
      status,
    });
    world.resendDomains.push({
      id: 'domain-fixture',
      name: `mail.${DOMAIN}`,
      status: 'partially_failed',
      records: [record('SPF', 'verified'), record('Receiving', 'failed')],
    });
    await open(world);
    expect(world.secrets!.RESEND_API_KEY).toBe(RESEND_KEY);
  });
});

describe('pnpm production:stripe', () => {
  async function onlineShop() {
    const world = realShop();
    await open(world);
    world.logs = [];
    world.calls = [];
    return world;
  }

  async function connect(world: World, keys: string[], args = ['--yes', SHOP]) {
    const answers: { ok?: boolean; message?: string }[] = [];
    let visiting: Promise<unknown> = Promise.resolve();
    await runLiveStripe(args, {
      ...world.deps,
      openBrowser: (url: string) => {
        const page = owner(url);
        visiting = (async () => {
          for (const key of keys) answers.push(await page.post('stripe', key));
          while ((await page.state().catch(() => ({}))).view === 'work');
        })();
      },
    });
    await visiting;
    return answers;
  }

  it('takes the live key on the page only and creates a live webhook', async () => {
    const world = await onlineShop();
    const answers = await connect(world, [
      STRIPE_KEY,
      `pk_live_${'a'.repeat(30)}`,
      'sk_live_••••1234',
      LIVE_KEY,
    ]);
    expect(answers.map(({ ok }) => ok)).toEqual([false, false, false, true]);
    expect(answers[0]!.message).toContain('ทดสอบ');
    expect(world.endpoints).toEqual([
      expect.objectContaining({
        url: `${SHOP}/api/integrations/stripe/webhook`,
        livemode: true,
        status: 'enabled',
      }),
    ]);
    expect(world.secrets!.STRIPE_SECRET_KEY).toBe(LIVE_KEY);
    const visible = JSON.stringify([world.logs, world.commands, world.config]);
    expect(visible).not.toMatch(/sk_live_f|whsec_/);
    const services = world.calls.filter(({ body }) => body.includes(LIVE_KEY));
    expect(services).toEqual([]);

    // Connected already: nothing is asked again.
    await connect(world, []);
    expect(world.endpoints).toHaveLength(1);
    await connect(world, [LIVE_KEY], ['--yes', SHOP, '--again']);
    expect(world.endpoints.map(({ status }) => status)).toEqual(['disabled', 'enabled']);
  });

  it('only prints the plan without --yes and refuses another address', async () => {
    const world = await onlineShop();
    await runLiveStripe([], world.deps);
    expect(world.logs.join('\n')).toContain(`--yes ${SHOP}`);
    await expect(connect(world, [], ['--yes', ADDRESS])).rejects.toThrow('ไม่ตรงกับร้านจริง');
    expect(changes(world).filter(({ url }) => url.host === 'api.stripe.com')).toEqual([]);
    await expect(runLiveStripe([], realShop().deps)).rejects.toMatchObject({ exit: 8 });
  });

  it('waits for an approved account and a key that may create payment pages', async () => {
    const world = await onlineShop();
    world.chargesEnabled = false;
    world.promptPay = 'off';
    let visiting: Promise<void> = Promise.resolve();
    await runLiveStripe(['--yes', SHOP], {
      ...world.deps,
      openBrowser: (url: string) => {
        const page = owner(url);
        visiting = (async () => {
          expect((await page.post('stripe', LIVE_KEY)).message).toContain('อนุมัติ');
          world.chargesEnabled = true;
          expect((await page.post('stripe', `rk_live_weak${'a'.repeat(20)}`)).message).toContain(
            'สิทธิ์ไม่พอ',
          );
          expect(world.endpoints).toEqual([]);
          await page.post('stripe', LIVE_KEY);
          while ((await page.state().catch(() => ({}))).view === 'work');
        })();
      },
    });
    await visiting;
    expect(world.logs.join('\n')).toContain('พร้อมเพย์');
  });

  it('asks for no key while the shop is not online or cannot be reached', async () => {
    // Stopped while waiting for the email domain: secrets are there, a deployed shop is not.
    const early = realShop();
    early.verifyAfter = Infinity;
    await expect(open(early)).rejects.toMatchObject({ exit: 4 });
    early.closedFor = Infinity;
    await expect(connect(early, [LIVE_KEY])).rejects.toMatchObject({ exit: 8 });

    const world = await onlineShop();
    await connect(world, [LIVE_KEY]);
    world.closedFor = Infinity;
    await expect(connect(world, [LIVE_KEY])).rejects.toMatchObject({ exit: 4 });
    for (const shop of [early, world])
      expect(shop.endpoints.filter(({ status }) => status === 'disabled')).toEqual([]);
    expect(early.endpoints).toEqual([]);
  });

  it('leaves nothing behind when the shop cannot store the key', async () => {
    const world = await onlineShop();
    world.failSecrets = true;
    await expect(connect(world, [LIVE_KEY])).rejects.toThrow();
    expect(world.endpoints).toEqual([]);
  });
});
