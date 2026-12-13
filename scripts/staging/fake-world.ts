/**
 * Cloudflare, Resend, Stripe and Wrangler for the tests of the setup commands, all simulated in
 * memory: nothing in these tests reaches the internet or a real account.
 */
import { readFileSync } from 'node:fs';

import { CHANGE_OWNER_EMAIL, CLOSE_OWNER_LINKS, writeSettings, writeStaging } from './lib.mjs';
import { awsClient, readCors } from './wrangler.mjs';

// Fixture values only: none of these is a real key, account or address.
export const ACCOUNT = 'acc0fixture';
export const ADDRESS = 'https://mali-cake.sample-shop.workers.dev';
export const CLOUDFLARE_TOKEN = `cfut_${'fixtureToken'.repeat(4)}`;
export const RESEND_KEY = `re_${'fixtureKey'.repeat(3)}`;
export const WRANGLER_TOKEN = 'fixture-wrangler-sign-in';
export const STRIPE_KEY = `sk_test_${'f1xtur3K'.repeat(4)}`;
export const OWNER = 'owner@resend.example';
export const DOMAIN = 'mali-cake.example';

const placeholders = {
  APP_NAME: 'REPLACE_WITH_SHOP_NAME',
  PUBLIC_APP_URL: 'https://REPLACE_WITH_PUBLIC_URL',
  R2_ACCOUNT_ID: 'REPLACE_WITH_CLOUDFLARE_ACCOUNT_ID',
  TURNSTILE_SITE_KEY: 'REPLACE_WITH_TURNSTILE_SITE_KEY',
  database_id: 'REPLACE_WITH_D1_DATABASE_ID',
};

// This shop's own file with its values reset, so a shop that is already set up still passes.
export const template = writeSettings(
  writeSettings(
    readFileSync(new URL('../../apps/worker/wrangler.jsonc', import.meta.url), 'utf8').replace(
      /^([ \t]*)"routes": .*$/m,
      '$1// "routes": [{ "pattern": "learn.your-domain.com", "custom_domain": true }],',
    ),
    'production',
    {
      ...placeholders,
      name: 'course-shop-production',
      MAIL_FROM: 'REPLACE_WITH_SHOP_NAME <REPLACE_WITH_SENDER@your-domain.com>',
      MEDIA_DELIVERY_BUCKET: 'course-shop-production-media-delivery',
      MEDIA_FILES_BUCKET: 'course-shop-production-media-files',
      MEDIA_MASTER_BUCKET: 'course-shop-production-media-master',
      database_name: 'course-shop-production',
    },
  ),
  'staging',
  {
    ...placeholders,
    name: 'course-shop-staging',
    MAIL_FROM: 'REPLACE_WITH_SHOP_NAME <onboarding@resend.dev>',
    MAIL_TEST_RECIPIENT_EMAIL: 'REPLACE_WITH_YOUR_RESEND_SIGNUP_EMAIL@example.com',
    MEDIA_DELIVERY_BUCKET: 'course-shop-staging-media-delivery',
    MEDIA_FILES_BUCKET: 'course-shop-staging-media-files',
    MEDIA_MASTER_BUCKET: 'course-shop-staging-media-master',
    database_name: 'course-shop-staging',
  },
);
export const named = writeStaging(template, { APP_NAME: 'Mali Cake', name: 'mali-cake' });

type Call = { method: string; url: URL; body: string };

/** Cloudflare, Resend and Stripe as the setup sees them, plus Wrangler and the project's files. */
export function fakeWorld(
  config = named,
  { address = ADDRESS, worker = 'mali-cake' }: { address?: string; worker?: string } = {},
) {
  const world = {
    config,
    subdomain: 'sample-shop',
    databases: [] as { uuid: string; name: string; num_tables: number }[],
    buckets: new Map<string, unknown>(),
    widgets: new Map<string, { sitekey: string; secret: string; domains: string[] }>(),
    /** Secrets on the Worker, or null while no Worker has this name. */
    secrets: null as Record<string, string> | null,
    zones: [] as { id: string; name: string; status: string; name_servers?: string[] }[],
    dns: [] as { type: string; name: string; content: string; [field: string]: unknown }[],
    /** Host name → Worker. */
    domains: new Map<string, string>(),
    /** How many times the new address doesn't answer before it opens. */
    closedFor: 0,
    /** Other addresses that show this shop. */
    alsoOpen: new Set<string>(),
    /** Cloudflare calls that fail once, as "METHOD path". */
    failOnce: new Set<string>(),
    /** Links in the owner's inbox that were closed. */
    closedLinks: [] as string[],
    databaseDown: false,
    tokenSeesDns: true,
    resendDomains: [] as { id: string; name: string; status: string; records: unknown[] }[],
    /** How many times Resend says "pending" before the domain is verified. */
    verifyAfter: 2,
    refreshed: 0,
    chargesEnabled: true,
    promptPay: 'on',
    owner: null as null | { id?: string; role: string; status: string; email?: string },
    /** Courses in the shop, and whether the samples can be uploaded. */
    courses: 0,
    uploadsWork: true,
    /** What the sample shop command finds there. */
    samples: [
      { id: 'c-photo', title: 'Photo', status: 'PUBLISHED', changed: 0, used: 0 },
      { id: 'c-bread', title: 'My bread', status: 'PUBLISHED', changed: 1, used: 0 },
    ],
    /** shop.config.json, as far as the setup looks at it. */
    shop: {
      instructor: { name: 'Mali' },
      courses: {} as Record<string, { poster?: string; cover?: string }>,
    },
    mail: '' as string,
    mailTo: '',
    bootstrapWorks: true,
    /** A shop made before /api/setup/owner existed: only its schedule creates the owner. */
    olderShop: false,
    /** The one-time owner settings on the site, and since when. */
    ownerSettings: null as null | {
      email: string;
      approvalId: string;
      since: number;
      used?: boolean;
    },
    ownerRequests: 0,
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

  /** What the Worker does with the one-time owner settings, at once or on its schedule. */
  function createOwner(mail: 'PENDING' | 'SENT') {
    const settings = world.ownerSettings!;
    const { email } = settings;
    // It refuses when another account is there already.
    if (!world.bootstrapWorks || settings.used) return;
    if (world.owner?.email && world.owner.email !== email) return;
    settings.used = true;
    world.owner = { id: 'owner', role: 'super_admin', status: 'PENDING_ACTIVATION', email };
    world.mailTo = email;
    world.mail = mail;
  }

  function cloudflareApi(call: Call, authorization: string) {
    const path = call.url.pathname.replace('/client/v4/', '');
    if (path === 'user/tokens/verify')
      return authorization === `Bearer ${CLOUDFLARE_TOKEN}`
        ? cf({ id: 'token-id-fixture', status: 'active' })
        : cfError(401, 1000);
    if (path === `accounts/${ACCOUNT}/tokens/verify`) return cfError(401, 1000);
    const records = /^zones\/([^/]+)\/dns_records$/.exec(path);
    if (records) {
      if (authorization !== `Bearer ${CLOUDFLARE_TOKEN}` || !world.tokenSeesDns)
        return cfError(403, 10000);
      if (call.method === 'GET') {
        const page = Number(call.url.searchParams.get('page'));
        return cf(world.dns.slice((page - 1) * 50, page * 50));
      }
      if (call.method !== 'POST') throw new Error('A DNS record was changed or removed');
      world.dns.push(JSON.parse(call.body));
      return cf({});
    }
    if (authorization !== `Bearer ${WRANGLER_TOKEN}`) return cfError(403);
    if (path === 'zones') return cf(world.zones);
    const route = path.replace(`accounts/${ACCOUNT}/`, '');
    const body = call.body ? JSON.parse(call.body) : {};
    if (world.failOnce.delete(`${call.method} ${route}`)) return cfError(500, 10001);
    if (route === 'workers/subdomain') {
      if (call.method === 'PUT') world.subdomain = body.subdomain;
      return world.subdomain ? cf({ subdomain: world.subdomain }) : cfError(404, 10007);
    }
    if (route === 'workers/domains')
      return cf([...world.domains].map(([hostname, service]) => ({ hostname, service })));
    if (route === `workers/scripts/${worker}/secrets`)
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
      if (world.databaseDown) return cfError(503);
      if (!world.databases[0]?.num_tables) return cfError(400, 7500);
      const waiting = world.owner?.status === 'PENDING_ACTIVATION';
      if (body.sql === CLOSE_OWNER_LINKS) {
        if (waiting && world.owner!.email === body.params[1])
          world.closedLinks.push(body.params[1]);
        return cf([{ results: [] }]);
      }
      if (body.sql === CHANGE_OWNER_EMAIL) {
        if (waiting && world.owner!.email === body.params[1]) world.owner!.email = body.params[0];
        return cf([{ results: [] }]);
      }
      if (body.sql.includes('FROM media m')) return cf([{ results: [] }]);
      if (body.sql.includes('FROM course c'))
        return cf([{ results: world.courses ? world.samples : [] }]);
      if (body.sql.includes('FROM course')) return cf([{ results: [{ total: world.courses }] }]);
      if (body.sql.includes('communication_job')) {
        const settings = world.ownerSettings;
        if (settings && world.clock - settings.since >= 5 * 60_000) createOwner('PENDING');
      }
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
      if (bucket[2] && call.method === 'GET')
        return world.buckets.get(bucket[1]!) ? cf(world.buckets.get(bucket[1]!)) : cfError(404);
      if (bucket[2]) world.buckets.set(bucket[1]!, body);
      return cf({});
    }
    if (route === 'challenges/widgets') {
      const widget = { sitekey: '0x4fixture', secret: 'turnstile-fixture', domains: body.domains };
      world.widgets.set(widget.sitekey, widget);
      return cf(widget);
    }
    if (route.startsWith('challenges/widgets/')) {
      const widget = world.widgets.get(route.split('/')[2]!);
      if (!widget) return cfError(404);
      if (call.method === 'PUT') widget.domains = body.domains;
      return cf(widget);
    }
    throw new Error(`Unexpected Cloudflare call ${call.method} ${path}`);
  }

  function resendApi(call: Call, authorization: string) {
    if (call.url.pathname === '/oauth/register') return reply(201, { client_id: 'client-fixture' });
    if (call.url.pathname === '/oauth/token') {
      const form = new URLSearchParams(call.body);
      const again = form.get('refresh_token') === 'refresh-fixture';
      if (again) world.refreshed += 1;
      return again || (form.get('code') === 'good-code' && form.get('code_verifier'))
        ? reply(200, {
            access_token: 'access-fixture',
            refresh_token: 'refresh-fixture',
            expires_in: 900,
          })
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
    if (call.url.pathname.startsWith('/domains')) {
      if (authorization !== 'Bearer access-fixture') return reply(401, {});
      const [, , id, action] = call.url.pathname.split('/');
      const domain = world.resendDomains.find((entry) => entry.id === id);
      if (action === 'verify') {
        if (domain!.status === 'not_started') domain!.status = 'pending';
        return reply(200, {});
      }
      if (domain) {
        if (domain.status === 'pending') {
          const added = domain.records.every((record) =>
            world.dns.some(({ content }) =>
              content.includes((record as { value: string }).value.replace(/"/g, '')),
            ),
          );
          world.verifyAfter -= 1;
          if (added && world.verifyAfter <= 0) domain.status = 'verified';
        }
        return reply(200, domain);
      }
      if (call.method === 'GET') return reply(200, { data: world.resendDomains });
      const created = {
        id: 'domain-fixture',
        name: JSON.parse(call.body).name,
        status: 'not_started',
        records: [
          { record: 'DKIM', type: 'TXT', name: 'resend._domainkey.mail', value: 'p=MIGfixture' },
          {
            record: 'SPF',
            type: 'MX',
            name: 'send.mail',
            value: 'feedback-smtp.ap-northeast-1.amazonses.com',
            priority: 10,
          },
          {
            record: 'SPF',
            type: 'TXT',
            name: 'send.mail',
            value: 'v=spf1 include:amazonses.com ~all',
          },
        ],
      };
      world.resendDomains.push(created);
      return reply(201, created);
    }
    if (call.url.pathname === '/emails') {
      const {
        from,
        to: [to],
      } = JSON.parse(call.body);
      const own = world.resendDomains.find(({ name }) => from.includes(`@${name}>`));
      if (!from.includes('resend.dev')) {
        if (!['verified', 'partially_failed'].includes(own?.status ?? ''))
          return reply(403, { message: 'The domain is not verified. Please, add and verify.' });
        world.sent.push(to);
        return reply(200, { id: 'mail' });
      }
      if (to !== OWNER)
        return reply(403, {
          message: `You can only send testing emails to your own email address (${OWNER}). To send emails to other recipients, please verify a domain.`,
        });
      world.sent.push(to);
      return reply(200, { id: 'mail' });
    }
    throw new Error(`Unexpected Resend call ${call.url.pathname}`);
  }

  function stripeApi(call: Call, authorization: string) {
    const form = new URLSearchParams(call.body);
    const live = /^Bearer (sk|rk)_live_/.test(authorization);
    if (call.url.pathname === '/v1/account')
      return reply(200, { charges_enabled: world.chargesEnabled });
    if (call.url.pathname === '/v1/checkout/sessions')
      return reply(authorization.includes('rk_live_weak') ? 403 : 400, {});
    if (call.url.pathname === '/v1/payment_method_configurations')
      return reply(200, {
        data: [{ is_default: true, promptpay: { display_preference: { value: world.promptPay } } }],
      });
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
      livemode: live,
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
    if (host === 'api.stripe.com') return stripeApi(call, authorization);
    if (host === `${ACCOUNT}.r2.cloudflarestorage.com`)
      return new Response(null, {
        status: authorization.includes('Credential=token-id-fixture/') ? 200 : 403,
      });
    if (world.alsoOpen.has(call.url.origin) && call.url.pathname === '/health/ready')
      return reply(200, {});
    if (call.url.href === `${address}/health/ready`)
      return reply((world.closedFor -= 1) < 0 ? 200 : 503, {});
    if (call.url.href === `${address}/api/setup/owner`) {
      world.ownerRequests += 1;
      if (world.closedFor >= 0) throw new Error('This computer cannot reach the address yet');
      const { approvalId } = JSON.parse(String(init.body));
      if (world.olderShop || approvalId !== world.ownerSettings?.approvalId) return reply(404, {});
      createOwner('SENT');
      return reply(200, { sent: true });
    }
    if (call.url.href === `${address}/api/integrations/stripe/webhook`)
      return reply(world.secrets?.STRIPE_SECRET_KEY ? 401 : 404, {});
    throw new Error(`Unexpected call to ${host}`);
  };

  const ok = (stdout = '') => ({ ok: true, stdout, stderr: '' });
  const project = {
    awsClient,
    buildShop: async () => ok(),
    readConfig: () => world.config,
    readShop: () => world.shop,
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
      if (args[0] === 'r2') return { ...ok(), ok: world.uploadsWork };
      if (args[0] === 'd1' && args[1] === 'execute') world.courses = 9;
      if (args[0] === 'secret') {
        if (world.failSecrets) return { ok: false, stdout: '', stderr: '' };
        world.secrets = { ...world.secrets, ...JSON.parse(input!) };
      }
      if (args[0] === 'd1') world.databases[0]!.num_tables = 40;
      if (args[0] === 'deploy') {
        world.secrets ??= {};
        const route = /^ *"routes": \[\{ "pattern": "([^"]+)"/m.exec(world.config);
        if (args[2] === 'production' && route) world.domains.set(route[1]!, worker);
        const setting = (name: string) =>
          args.find((arg) => arg.startsWith(`${name}:`))?.slice(name.length + 1) ?? '';
        world.ownerSettings = args.includes('--var')
          ? {
              email: setting('OWNER_BOOTSTRAP_EMAIL'),
              approvalId: setting('OWNER_BOOTSTRAP_APPROVAL_ID'),
              since: world.clock,
            }
          : null;
        if (!world.ownerSettings && world.mail === 'PENDING') world.mail = 'SENT';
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
export function owner(pageUrl: string) {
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

export async function allowInResend(
  page: ReturnType<typeof owner>,
  pageUrl: string,
  code = 'good-code',
) {
  const started = await page.visit(`${pageUrl}/resend`);
  const authorize = new URL(started.headers.get('location')!);
  const back = new URL(authorize.searchParams.get('redirect_uri')!);
  back.searchParams.set('state', authorize.searchParams.get('state')!);
  if (code) back.searchParams.set('code', code);
  return { authorize, back, response: await page.visit(back.href) };
}
