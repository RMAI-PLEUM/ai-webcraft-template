import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { readStaging, writeStaging } from './lib.mjs';
import { runSetup } from './setup.mjs';
import { runStripe } from './stripe.mjs';
import { awsClient, readCors } from './wrangler.mjs';

// Fixture values only: none of these is a real key, account or address.
const ACCOUNT = 'acc0fixture';
const ADDRESS = 'https://mali-cake.sample-shop.workers.dev';
const CLOUDFLARE_TOKEN = `cfut_${'fixtureToken'.repeat(4)}`;
const RESEND_KEY = `re_${'fixtureKey'.repeat(3)}`;
const WRANGLER_TOKEN = 'fixture-wrangler-sign-in';
const STRIPE_KEY = `sk_test_${'f1xtur3K'.repeat(4)}`;
const OWNER = 'owner@resend.example';

// This shop's own file with the staging values reset, so a shop that is already set up still passes.
const template = writeStaging(
  readFileSync(new URL('../../apps/worker/wrangler.jsonc', import.meta.url), 'utf8'),
  {
    name: 'course-shop-staging',
    APP_NAME: 'REPLACE_WITH_SHOP_NAME',
    MAIL_FROM: 'REPLACE_WITH_SHOP_NAME <onboarding@resend.dev>',
    MAIL_TEST_RECIPIENT_EMAIL: 'REPLACE_WITH_YOUR_RESEND_SIGNUP_EMAIL@example.com',
    MEDIA_DELIVERY_BUCKET: 'course-shop-staging-media-delivery',
    MEDIA_FILES_BUCKET: 'course-shop-staging-media-files',
    MEDIA_MASTER_BUCKET: 'course-shop-staging-media-master',
    PUBLIC_APP_URL: 'https://REPLACE_WITH_PUBLIC_URL',
    R2_ACCOUNT_ID: 'REPLACE_WITH_CLOUDFLARE_ACCOUNT_ID',
    TURNSTILE_SITE_KEY: 'REPLACE_WITH_TURNSTILE_SITE_KEY',
    database_id: 'REPLACE_WITH_D1_DATABASE_ID',
    database_name: 'course-shop-staging',
  },
);
const named = writeStaging(template, { APP_NAME: 'Mali Cake', name: 'mali-cake' });

type Call = { method: string; url: URL; body: string };

/** Cloudflare, Resend and Stripe as the setup sees them, plus Wrangler and the project's files. */
function fakeWorld(config = named) {
  const world = {
    config,
    subdomain: 'sample-shop',
    databases: [] as { uuid: string; name: string; num_tables: number }[],
    buckets: new Map<string, unknown>(),
    widgets: new Map<string, { sitekey: string; secret: string; domains: string[] }>(),
    /** Secrets on the Worker, or null while no Worker has this name. */
    secrets: null as Record<string, string> | null,
    owner: null as null | { role: string; status: string },
    mail: '' as string,
    bootstrapWorks: true,
    endpoints: [] as {
      id: string;
      url: string;
      status: string;
      enabled_events: string[];
      livemode: boolean;
    }[],
    calls: [] as Call[],
    commands: [] as string[][],
    logs: [] as string[],
    sent: [] as string[],
    revoked: 0,
    failSecrets: false,
    clock: Date.parse('2026-12-12T00:00:00Z'),
  };

  const reply = (status: number, value: unknown) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const cf = (result: unknown) => reply(200, { success: true, errors: [], result });
  const cfError = (status: number, code = 0) =>
    reply(status, { success: false, errors: [{ code, message: 'no' }], result: null });

  function cloudflareApi(call: Call, authorization: string) {
    const path = call.url.pathname.replace('/client/v4/', '');
    if (path === 'user/tokens/verify')
      return authorization === `Bearer ${CLOUDFLARE_TOKEN}`
        ? cf({ id: 'token-id-fixture', status: 'active' })
        : cfError(401, 1000);
    if (path === `accounts/${ACCOUNT}/tokens/verify`) return cfError(401, 1000);
    if (authorization !== `Bearer ${WRANGLER_TOKEN}`) return cfError(403);
    const route = path.replace(`accounts/${ACCOUNT}/`, '');
    const body = call.body ? JSON.parse(call.body) : {};
    if (route === 'workers/subdomain') {
      if (call.method === 'PUT') world.subdomain = body.subdomain;
      return world.subdomain ? cf({ subdomain: world.subdomain }) : cfError(404, 10007);
    }
    if (route === 'workers/scripts/mali-cake/secrets')
      return world.secrets
        ? cf(Object.keys(world.secrets).map((name) => ({ name, type: 'secret_text' })))
        : cfError(404, 10007);
    if (route === 'd1/database' && call.method === 'GET') return cf(world.databases);
    if (route === 'd1/database') {
      const database = { uuid: 'db-fixture', name: body.name, num_tables: 0 };
      world.databases.push(database);
      return cf(database);
    }
    if (route === 'd1/database/db-fixture/query') {
      if (!world.databases[0]?.num_tables) return cfError(400, 7500);
      const rows = body.sql.includes('communication_job')
        ? world.mail
          ? [{ status: world.mail }]
          : []
        : world.owner
          ? [world.owner]
          : [];
      return cf([{ results: rows }]);
    }
    if (route.startsWith('d1/database/')) return cf(world.databases[0]);
    if (route === 'r2/buckets') {
      world.buckets.set(body.name, null);
      return cf({});
    }
    const bucket = /^r2\/buckets\/([^/]+)(\/cors)?$/.exec(route);
    if (bucket) {
      if (!world.buckets.has(bucket[1]!)) return cfError(404, 10006);
      if (bucket[2]) world.buckets.set(bucket[1]!, body);
      return cf({});
    }
    if (route === 'challenges/widgets') {
      const widget = { sitekey: '0x4fixture', secret: 'turnstile-fixture', domains: body.domains };
      world.widgets.set(widget.sitekey, widget);
      return cf(widget);
    }
    if (route.startsWith('challenges/widgets/')) return cf(world.widgets.get(route.split('/')[2]!));
    throw new Error(`Unexpected Cloudflare call ${call.method} ${path}`);
  }

  function resendApi(call: Call, authorization: string) {
    if (call.url.pathname === '/oauth/register') return reply(201, { client_id: 'client-fixture' });
    if (call.url.pathname === '/oauth/token') {
      const form = new URLSearchParams(call.body);
      return form.get('code') === 'good-code' && form.get('code_verifier')
        ? reply(200, { access_token: 'access-fixture', refresh_token: 'refresh-fixture' })
        : reply(400, {});
    }
    if (call.url.pathname === '/oauth/revoke') {
      world.revoked += 1;
      return reply(200, {});
    }
    if (call.url.pathname === '/api-keys')
      return authorization === 'Bearer access-fixture' &&
        JSON.parse(call.body).permission === 'sending_access'
        ? reply(201, { token: RESEND_KEY })
        : reply(401, {});
    if (call.url.pathname === '/emails') {
      const [to] = JSON.parse(call.body).to;
      if (to !== OWNER)
        return reply(403, {
          message: `You can only send testing emails to your own email address (${OWNER}). To send emails to other recipients, please verify a domain.`,
        });
      world.sent.push(to);
      return reply(200, { id: 'mail' });
    }
    throw new Error(`Unexpected Resend call ${call.url.pathname}`);
  }

  function stripeApi(call: Call) {
    const form = new URLSearchParams(call.body);
    if (call.method === 'GET') return reply(200, { data: world.endpoints });
    const id = call.url.pathname.split('/')[3];
    if (call.method === 'DELETE') {
      world.endpoints = world.endpoints.filter((endpoint) => endpoint.id !== id);
      return reply(200, {});
    }
    if (id) {
      world.endpoints.find((endpoint) => endpoint.id === id)!.status = 'disabled';
      return reply(200, {});
    }
    const endpoint = {
      id: `we_${world.endpoints.length + 1}`,
      url: form.get('url')!,
      status: 'enabled',
      enabled_events: form.getAll('enabled_events[]'),
      livemode: false,
    };
    world.endpoints.push(endpoint);
    return reply(200, { ...endpoint, secret: `whsec_${'f1x7ur3'.repeat(4)}` });
  }

  const fetch = async (input: string | URL, init: RequestInit = {}) => {
    const call = {
      method: init.method ?? 'GET',
      url: new URL(String(input)),
      body: String(init.body ?? ''),
    };
    world.calls.push(call);
    const authorization = new Headers(init.headers).get('authorization') ?? '';
    const { host } = call.url;
    if (host === 'api.cloudflare.com') return cloudflareApi(call, authorization);
    if (host === 'api.resend.com') return resendApi(call, authorization);
    if (host === 'api.stripe.com') return stripeApi(call);
    if (host === `${ACCOUNT}.r2.cloudflarestorage.com`)
      return new Response(null, {
        status: authorization.includes('Credential=token-id-fixture/') ? 200 : 403,
      });
    if (call.url.href === `${ADDRESS}/health/ready`) return reply(200, {});
    if (call.url.href === `${ADDRESS}/api/integrations/stripe/webhook`)
      return reply(world.secrets?.STRIPE_SECRET_KEY ? 401 : 404, {});
    throw new Error(`Unexpected call to ${host}`);
  };

  const ok = (stdout = '') => ({ ok: true, stdout, stderr: '' });
  const project = {
    awsClient,
    buildShop: async () => ok(),
    readConfig: () => world.config,
    readCors,
    root: '',
    tail: () => '',
    tokenSource: () => async () => WRANGLER_TOKEN,
    writeConfig: (text: string) => {
      world.config = text;
    },
    wrangler: async (args: string[], { input }: { input?: string } = {}) => {
      world.commands.push(args);
      if (args[0] === 'whoami')
        return ok(
          JSON.stringify({
            loggedIn: true,
            email: 'someone@cloudflare.example',
            accounts: [{ id: ACCOUNT, name: 'Sample' }],
          }),
        );
      if (args[0] === 'secret') {
        if (world.failSecrets) return { ok: false, stdout: '', stderr: '' };
        world.secrets = { ...world.secrets, ...JSON.parse(input!) };
      }
      if (args[0] === 'd1') world.databases[0]!.num_tables = 40;
      if (args[0] === 'deploy') {
        world.secrets ??= {};
        if (args.includes('--var') && world.bootstrapWorks) {
          world.owner = { role: 'super_admin', status: 'PENDING_ACTIVATION' };
          world.mail = 'PENDING';
        } else if (world.mail === 'PENDING') world.mail = 'SENT';
      }
      return ok();
    },
  };
  const deps = {
    fetch,
    log: (line: string) => void world.logs.push(line),
    now: () => world.clock,
    project,
    readDevVars: () => `STRIPE_SECRET_KEY="${STRIPE_KEY}"\n`,
    wait: async (ms: number) => void (world.clock += ms),
  };
  return Object.assign(world, { deps });
}

/** What the owner does in the page: paste, press Allow. Returns what the page answered. */
function owner(pageUrl: string) {
  const origin = new URL(pageUrl).origin;
  const post = async (path: string, value: string, from = origin) => {
    const response = await fetch(`${pageUrl}/${path}`, {
      method: 'POST',
      headers: { Origin: from, 'Content-Type': 'application/json' },
      body: JSON.stringify({ value }),
    });
    return response.status === 200 ? response.json() : { status: response.status };
  };
  const visit = (url: string) => fetch(url, { redirect: 'manual' });
  const state = async () => (await fetch(`${pageUrl}/state`)).json();
  return { origin, post, state, visit };
}

async function allowInResend(page: ReturnType<typeof owner>, pageUrl: string, code = 'good-code') {
  const started = await page.visit(`${pageUrl}/resend`);
  const authorize = new URL(started.headers.get('location')!);
  const back = new URL(authorize.searchParams.get('redirect_uri')!);
  back.searchParams.set('state', authorize.searchParams.get('state')!);
  if (code) back.searchParams.set('code', code);
  return { authorize, back, response: await page.visit(back.href) };
}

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
    expect(changed).toHaveLength(6);
    expect(world.config.split('"production": {')[1]).toBe(named.split('"production": {')[1]);
    for (const command of world.commands)
      if (command.includes('--env')) expect(command[command.indexOf('--env') + 1]).toBe('staging');
    expect(JSON.stringify([world.calls, world.commands])).not.toContain('course-shop-production');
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
