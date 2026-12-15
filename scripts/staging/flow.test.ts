import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  ACCOUNT,
  ADDRESS,
  CLOUDFLARE_TOKEN,
  OWNER,
  RESEND_KEY,
  STRIPE_KEY,
  WRANGLER_TOKEN,
  allowInResend,
  fakeWorld,
  named,
  owner,
  template,
} from './fake-world';
import { readStaging } from './lib.mjs';
import { runSamples } from './samples.mjs';
import { runSetup } from './setup.mjs';
import { runStripe } from './stripe.mjs';

/** Run the whole setup with an owner who does both steps right. */
async function setUp(world: ReturnType<typeof fakeWorld>, args: string[] = ['--yes', ADDRESS]) {
  let visiting: Promise<unknown> = Promise.resolve();
  await runSetup(args, {
    ...world.deps,
    openBrowser: (url: string) => {
      const page = owner(url);
      visiting = (async () => {
        const view = async () => (await page.state().catch(() => ({ view: 'closed' }))).view;
        if ((await view()) === 'r2') await page.post('r2', CLOUDFLARE_TOKEN);
        if ((await view()) === 'resend') await allowInResend(page, url);
        while (['work', 'resend'].includes(await view()));
      })();
    },
  });
  await visiting;
}

/** The simulated clock moves only while the command waits. */
const ONLINE = fakeWorld().clock;

const deploys = (world: ReturnType<typeof fakeWorld>) =>
  world.commands.filter(([command]) => command === 'deploy');

describe('pnpm staging:setup', () => {
  it('prints the plan without changing anything', async () => {
    const world = fakeWorld();
    await runSetup([], world.deps);
    expect(world.logs.join('\n')).toContain(`--yes ${ADDRESS}`);
    expect(world.config).toBe(named);
    expect(world.calls.every(({ method }) => method === 'GET')).toBe(true);
    expect(world.commands.map(([command]) => command)).toEqual(['whoami']);
  });

  it('puts a new test shop online from one paste and one Allow', async () => {
    const world = fakeWorld();
    await setUp(world);

    const config = readStaging(world.config);
    expect(config).toMatchObject({
      MAIL_FROM: 'Mali Cake <onboarding@resend.dev>',
      MAIL_TEST_RECIPIENT_EMAIL: OWNER,
      PUBLIC_APP_URL: ADDRESS,
      R2_ACCOUNT_ID: ACCOUNT,
      TURNSTILE_SITE_KEY: '0x4fixture',
      database_id: 'db-fixture',
    });
    expect([...world.buckets.keys()]).toEqual([
      'course-shop-staging-media-master',
      'course-shop-staging-media-delivery',
      'course-shop-staging-media-files',
    ]);
    expect(JSON.stringify([...world.buckets.values()])).not.toContain('REPLACE_');
    expect(JSON.stringify([...world.buckets.values()])).toContain(ADDRESS);
    expect(world.widgets.get('0x4fixture')!.domains).toEqual(['mali-cake.sample-shop.workers.dev']);
    expect(world.secrets).toMatchObject({
      R2_ACCESS_KEY_ID: 'token-id-fixture',
      R2_SECRET_ACCESS_KEY: createHash('sha256').update(CLOUDFLARE_TOKEN).digest('hex'),
      RESEND_API_KEY: RESEND_KEY,
      TURNSTILE_SECRET_KEY: 'turnstile-fixture',
    });
    expect(world.secrets!.BETTER_AUTH_SECRET!.length).toBeGreaterThanOrEqual(32);
    expect(world.revoked).toBe(1);
    expect(world.sent).toEqual([OWNER]);

    // The one-time owner settings are on the first deploy only.
    expect(deploys(world)).toHaveLength(2);
    expect(deploys(world)[0]!.join(' ')).toContain(`OWNER_BOOTSTRAP_EMAIL:${OWNER}`);
    expect(deploys(world)[1]).toEqual(['deploy', '--env', 'staging']);
    expect(world.config).not.toContain('OWNER_BOOTSTRAP_EMAIL');
  });

  it('never shows a secret in its output, its commands or a file', async () => {
    const world = fakeWorld();
    await setUp(world);
    const visible = [world.logs.join('\n'), JSON.stringify(world.commands), world.config].join(
      '\n',
    );
    const hidden = [CLOUDFLARE_TOKEN, WRANGLER_TOKEN, ...Object.values(world.secrets!)];
    for (const secret of hidden.filter((value) => value !== 'token-id-fixture'))
      expect(visible).not.toContain(secret);
  });

  it('leaves the real shop and every other line of wrangler.jsonc alone', async () => {
    const world = fakeWorld();
    await setUp(world);
    const changed = world.config.split('\n').filter((line, i) => line !== named.split('\n')[i]);
    expect(changed).toHaveLength(7);
    // The one local line: Stripe shows the demo site's pictures on a local test payment page.
    expect(world.config.split('"staging": {')[0]).toContain(
      `"CHECKOUT_IMAGE_SITE_URL": "${ADDRESS}"`,
    );
    expect(world.config.split('"production": {')[1]).toBe(named.split('"production": {')[1]);
    for (const command of world.commands)
      if (command.includes('--env')) expect(command[command.indexOf('--env') + 1]).toBe('staging');
    expect(JSON.stringify([world.calls, world.commands])).not.toContain('course-shop-production');
  });

  it('still finishes for a shop whose wrangler.jsonc has no local picture setting', async () => {
    const older = named.replace(/\n\s*"CHECKOUT_IMAGE_SITE_URL": "",/, '');
    expect(older).not.toBe(named);
    const world = fakeWorld(older);
    await setUp(world);
    expect(world.config).not.toContain('CHECKOUT_IMAGE_SITE_URL');
    expect(readStaging(world.config).PUBLIC_APP_URL).toBe(ADDRESS);
  });

  it('continues where it stopped and keeps the sign-in secret', async () => {
    const world = fakeWorld();
    await setUp(world);
    const secret = world.secrets!.BETTER_AUTH_SECRET;
    world.owner = { role: 'super_admin', status: 'ACTIVE' };
    world.commands = [];
    const config = world.config;
    await setUp(world);
    expect(world.config).toBe(config);
    expect(world.secrets!.BETTER_AUTH_SECRET).toBe(secret);
    expect(world.databases).toHaveLength(1);
    expect(world.commands.some(([command]) => command === 'secret')).toBe(false);
    expect(deploys(world)).toEqual([['deploy', '--env', 'staging']]);
  });

  it('sends the password email as soon as the site is online', async () => {
    const world = fakeWorld();
    await setUp(world);
    expect(world).toMatchObject({ mail: 'SENT', mailTo: OWNER, ownerRequests: 1 });
    expect(world.clock - ONLINE).toBeLessThan(60_000);
    expect(world.ownerSettings).toBeNull();
    const id = /OWNER_BOOTSTRAP_APPROVAL_ID:(\S+)/.exec(deploys(world)[0]!.join(' '))![1]!;
    expect(id).toMatch(/^setup-[0-9a-f]{24}$/);
    expect(world.logs.join('\n')).not.toContain(id);
  });

  it('waits for the schedule of a shop made before the immediate email', async () => {
    const world = fakeWorld();
    world.olderShop = true;
    await setUp(world);
    expect(world).toMatchObject({ mail: 'SENT', mailTo: OWNER, ownerSettings: null });
    expect(world.clock - ONLINE).toBeGreaterThanOrEqual(5 * 60_000);
    expect(deploys(world)).toHaveLength(2);
  });

  it('fills a new shop with the samples once, and never again after the owner signed in', async () => {
    const world = fakeWorld();
    await setUp(world);
    expect(world.courses).toBe(9);
    // The owner signed in and removed the samples.
    world.owner = { id: 'owner', role: 'super_admin', status: 'ACTIVE' };
    world.courses = 0;
    await setUp(world);
    expect(world.courses).toBe(0);

    const empty = fakeWorld();
    await setUp(empty, ['--yes', ADDRESS, '--no-samples']);
    expect(empty.courses).toBe(0);
  });

  it('still finishes when the samples cannot be added', async () => {
    const world = fakeWorld();
    world.uploadsWork = false;
    await setUp(world);
    expect(world).toMatchObject({ courses: 0, mail: 'SENT' });
    expect(world.logs.join('\n')).toContain('pnpm staging:samples add');
  });

  it('removes the samples only for the right address, and says what stays', async () => {
    const world = fakeWorld();
    await setUp(world);
    const before = world.commands.length;
    world.logs = [];
    await runSamples([], world.deps);
    expect(world.logs.join('\n')).toMatch(/Photo[\s\S]*remove --yes https[\s\S]*My bread/);
    await expect(
      runSamples(['remove', '--yes', 'https://other.example'], world.deps),
    ).rejects.toThrow(/ยังไม่ได้ลบอะไร/);
    await expect(runSamples(['add'], world.deps)).rejects.toThrow(/มีคอร์สอยู่แล้ว/);
    const executed = () =>
      world.commands.slice(before).filter(([a, b]) => a === 'd1' && b === 'execute');
    expect(executed()).toEqual([]);
    await runSamples(['remove', '--yes', ADDRESS], world.deps);
    expect(executed()).toHaveLength(1);
    expect(executed()[0]).toEqual(expect.arrayContaining(['--remote', '--env', 'staging']));
    await expect(runSamples(['remove', '--yes', ADDRESS], fakeWorld().deps)).rejects.toThrow(
      /staging:setup/,
    );
  });

  it('takes the owner settings off again when the email never goes out', async () => {
    const world = fakeWorld();
    world.bootstrapWorks = false;
    await expect(setUp(world)).rejects.toMatchObject({ exit: 4 });
    expect(deploys(world).at(-1)).toEqual(['deploy', '--env', 'staging']);
  });

  it('refuses to touch another project with the same name', async () => {
    const world = fakeWorld();
    world.secrets = {};
    await expect(setUp(world)).rejects.toMatchObject({ exit: 6 });
    expect(world.config).toBe(named);
    expect(world.calls.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('refuses a database that already holds data unless told to reuse it', async () => {
    const world = fakeWorld();
    world.databases.push({ uuid: 'db-fixture', name: 'course-shop-staging', num_tables: 40 });
    await expect(setUp(world)).rejects.toMatchObject({ exit: 6 });
    expect(world.config).toBe(named);
    await setUp(world, ['--yes', ADDRESS, '--reuse-database']);
    expect(readStaging(world.config).database_id).toBe('db-fixture');
    expect(world.databases).toHaveLength(1);
  });

  it('does nothing when the confirmed address is not this shop', async () => {
    const world = fakeWorld();
    await expect(setUp(world, ['--yes', 'https://other.example.workers.dev'])).rejects.toThrow();
    expect(world.config).toBe(named);
    expect(world.calls.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('asks for the English shop name and for a workers.dev name first', async () => {
    await expect(runSetup([], fakeWorld(template).deps)).rejects.toMatchObject({ exit: 2 });
    const world = fakeWorld();
    world.subdomain = '';
    await expect(runSetup([], world.deps)).rejects.toMatchObject({ exit: 5 });
    await runSetup(['--workers-dev', 'sample-shop'], world.deps);
    expect(world.subdomain).toBe('sample-shop');
  });

  it('guards the page: wrong values, other sites and foreign callbacks get nowhere', async () => {
    const world = fakeWorld();
    let visiting: Promise<void> = Promise.resolve();
    await runSetup(['--yes', ADDRESS], {
      ...world.deps,
      openBrowser: (url: string) => {
        const page = owner(url);
        visiting = (async () => {
          expect((await page.visit(`${page.origin}/`)).status).toBe(404);
          expect((await page.visit(`${page.origin}/resend/callback?code=x&state=y`)).status).toBe(
            404,
          );
          expect(await page.post('r2', CLOUDFLARE_TOKEN, 'https://evil.example')).toEqual({
            status: 403,
          });
          expect((await page.post('r2', STRIPE_KEY)).message).toContain('Stripe');
          expect((await page.post('r2', 'x'.repeat(44))).message).toContain('ไม่รู้จัก');
          expect((await page.state()).view).toBe('r2');
          expect((await page.post('r2', CLOUDFLARE_TOKEN)).state.view).toBe('resend');

          const denied = await allowInResend(page, url, '');
          expect(denied.authorize.origin).toBe('https://api.resend.com');
          expect(denied.authorize.searchParams.get('code_challenge_method')).toBe('S256');
          expect((await page.state()).message).toContain('อนุญาต');
          // The same answer can't be used twice.
          expect((await page.visit(`${denied.back.href}&code=good-code`)).status).toBe(404);

          expect((await page.post('resend-key', 'not-a-key')).message).toContain('re_');
          expect((await page.post('resend-key', RESEND_KEY)).state.view).toBe('work');
          const shown = await (await page.visit(url)).text();
          expect(shown).toContain('Mali Cake');
          expect(shown).not.toContain(CLOUDFLARE_TOKEN);
        })();
      },
    });
    await visiting;
    expect(world.secrets!.RESEND_API_KEY).toBe(RESEND_KEY);
  });
});

describe('pnpm staging:stripe', () => {
  async function onlineShop() {
    const world = fakeWorld();
    await setUp(world);
    world.logs = [];
    return world;
  }

  it('connects the test site with the key this computer already has', async () => {
    const world = await onlineShop();
    await runStripe([], world.deps);
    expect(world.endpoints).toEqual([
      expect.objectContaining({
        url: `${ADDRESS}/api/integrations/stripe/webhook`,
        enabled_events: [
          'checkout.session.completed',
          'checkout.session.async_payment_succeeded',
          'charge.refunded',
        ],
      }),
    ]);
    expect(world.secrets!.STRIPE_SECRET_KEY).toBe(STRIPE_KEY);
    expect(world.secrets!.STRIPE_WEBHOOK_SECRET).toMatch(/^whsec_/);
    expect(world.logs.join('\n')).not.toMatch(/sk_test_|whsec_/);
    expect(JSON.stringify(world.commands)).not.toMatch(/sk_test_|whsec_/);

    await runStripe([], world.deps);
    expect(world.endpoints).toHaveLength(1);
  });

  it('turns off the endpoint it replaces', async () => {
    const world = await onlineShop();
    await runStripe([], world.deps);
    await runStripe(['--again'], world.deps);
    expect(world.endpoints.map(({ status }) => status)).toEqual(['disabled', 'enabled']);
  });

  it('removes the new endpoint when the site cannot store its secret', async () => {
    const world = await onlineShop();
    world.failSecrets = true;
    await expect(runStripe([], world.deps)).rejects.toThrow();
    expect(world.endpoints).toEqual([]);
  });

  it('needs a test key and a site that is online', async () => {
    const world = await onlineShop();
    for (const value of ['', `sk_live_${'a'.repeat(30)}`])
      await expect(
        runStripe([], { ...world.deps, readDevVars: () => `STRIPE_SECRET_KEY="${value}"\n` }),
      ).rejects.toMatchObject({ exit: 7 });
    expect(world.endpoints).toEqual([]);
    await expect(runStripe([], fakeWorld().deps)).rejects.toMatchObject({ exit: 8 });
  });
});
