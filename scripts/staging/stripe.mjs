#!/usr/bin/env node
/**
 * `pnpm staging:stripe`: connect the TEST site to Stripe in test mode. Nothing to copy: it uses
 * the test key `pnpm stripe:connect` already saved on this computer, creates the webhook endpoint
 * in Stripe, and stores the key and the endpoint's signing secret as Cloudflare secrets.
 * Keys are never printed. A live key is refused. Only the "staging" environment is touched.
 *
 *   pnpm staging:stripe           connect (does nothing when it already is)
 *   pnpm staging:stripe --again   make a new webhook endpoint and store both values again
 *
 * Exit codes: 0 connected, 1 failed, 2 no shop name, 3 sign in to Cloudflare,
 * 7 connect this computer first (`pnpm stripe:connect`), 8 the test site isn't online yet.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  SECRET_KEY,
  WEBHOOK_EVENTS,
  WEBHOOK_PATH,
  WEBHOOK_SECRET,
  classifyKey,
  isWebhookSecret,
  readDevVar,
} from '../stripe/lib.mjs';
import { SetupError, stripe, wait as realWait } from './cloud.mjs';
import { isPlaceholder, parseArguments } from './lib.mjs';
import { inspect, storeSecrets } from './setup.mjs';
import * as project from './wrangler.mjs';

function readDevVars() {
  const path = join(project.root, 'apps', 'worker', '.dev.vars');
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function testKeyError({ status }, what) {
  if (status === 401)
    return new SetupError(
      'Stripe ไม่รู้จักคีย์ในเครื่องแล้ว รัน pnpm stripe:connect เพื่อวางคีย์ใหม่',
      7,
    );
  if (status === 403)
    return new SetupError(
      'คีย์ในเครื่องไม่มีสิทธิ์สร้าง webhook รัน pnpm stripe:connect แล้ววาง Secret key (sk_test_)',
      7,
    );
  return new SetupError(`Stripe ${what}ไม่สำเร็จ (${status})`);
}

/** Enabled webhook endpoints of this Stripe account for one address. */
export async function endpointsFor(api, endpoint, stripeError) {
  const listed = await api('GET', '/webhook_endpoints?limit=100');
  if (!listed.ok) throw stripeError(listed, 'อ่านรายการ webhook ');
  return listed.payload.data.filter(({ status, url }) => url === endpoint && status === 'enabled');
}

/**
 * Create the webhook endpoint with this key, store the key and the endpoint's signing secret as
 * secrets of one site, and turn off older endpoints of the same address. When the secrets can't
 * be stored, the new endpoint is removed again and nothing has changed.
 */
export async function connectSite(context, { api, key, live, older, log, stripeError }) {
  const { config, place } = context;
  const mode = live ? 'โหมดจริง' : 'โหมดทดสอบ';
  const created = await api('POST', '/webhook_endpoints', [
    ['url', new URL(WEBHOOK_PATH, config.PUBLIC_APP_URL).href],
    ['description', `${config.APP_NAME} ${live ? 'shop' : 'test shop'}`],
    ...WEBHOOK_EVENTS.map((event) => ['enabled_events[]', event]),
  ]);
  if (!created.ok) throw stripeError(created, 'สร้าง webhook ');
  const { id, secret, livemode } = created.payload;
  const undo = () => api('DELETE', `/webhook_endpoints/${id}`);
  if (Boolean(livemode) !== live || !isWebhookSecret(secret)) {
    await undo();
    throw new SetupError(`Stripe ตอบ webhook ที่ไม่ใช่${mode} ลบออกแล้ว ไม่มีอะไรเปลี่ยน`);
  }
  try {
    await storeSecrets(context, { [SECRET_KEY]: key, [WEBHOOK_SECRET]: secret });
  } catch (error) {
    await undo();
    throw error;
  }
  log(`✓ สร้าง webhook ใน Stripe (${mode}) และใส่ค่าใน${place.site}แล้ว (ไม่แสดงค่า)`);

  // An older endpoint for the same address signs with a secret the shop no longer has.
  for (const old of older) {
    const off = await api('POST', `/webhook_endpoints/${old.id}`, [['disabled', 'true']]);
    log(
      off.ok
        ? '✓ ปิด webhook เก่าของที่อยู่เดียวกันแล้ว (ไม่ได้ลบ)'
        : '! ยังมี webhook เก่าของที่อยู่เดียวกันใน Stripe ปิดเองได้',
    );
  }
}

/** 401 means the shop checks Stripe's signature; 404 means it has no keys yet. */
export async function webhookAnswer(context, { fetch, wait }, attempts = 20) {
  const endpoint = new URL(WEBHOOK_PATH, context.config.PUBLIC_APP_URL).href;
  let status = 0;
  for (let attempt = 0; attempt < attempts && status !== 401; attempt += 1) {
    if (attempt) await wait(3_000);
    status = await fetch(endpoint, { method: 'POST', body: '{}' })
      .then((response) => response.status)
      .catch(() => 0);
  }
  return status;
}

export async function runStripe(argv, overrides = {}) {
  const deps = {
    fetch: globalThis.fetch,
    log: console.log,
    project,
    readDevVars,
    wait: realWait,
    ...overrides,
  };
  const { fetch, log } = deps;
  deps.options = parseArguments(argv, { flags: ['again'], values: ['account'] });

  const context = await inspect(deps);
  const { config, secretNames } = context;
  if (isPlaceholder(config.PUBLIC_APP_URL) || !context.workerExists)
    throw new SetupError('เว็บเดโมยังไม่ขึ้น ทำ pnpm staging:setup ให้เสร็จก่อน', 8);
  const endpoint = new URL(WEBHOOK_PATH, config.PUBLIC_APP_URL).href;

  const saved = classifyKey(readDevVar(deps.readDevVars(), SECRET_KEY));
  if (!saved.ok)
    throw new SetupError(
      saved.reason === 'LIVE_KEY'
        ? 'ในเครื่องมีคีย์รับเงินจริงอยู่ เว็บเดโมใช้คีย์ทดสอบเท่านั้น รัน pnpm stripe:connect แล้ววางคีย์ sk_test_'
        : 'ยังไม่ได้เชื่อม Stripe ในเครื่องนี้ รัน pnpm stripe:connect ก่อน',
      7,
    );

  const api = stripe({ fetch, key: saved.key });
  const older = await endpointsFor(api, endpoint, testKeyError);
  const complete = older.some(
    ({ enabled_events: events }) =>
      events.includes('*') || WEBHOOK_EVENTS.every((event) => events.includes(event)),
  );
  const stored = secretNames.has(SECRET_KEY) && secretNames.has(WEBHOOK_SECRET);
  if (stored && complete && !deps.options.again) {
    log(`✓ เว็บเดโมเชื่อม Stripe โหมดทดสอบอยู่แล้ว: ${config.PUBLIC_APP_URL}`);
    return;
  }

  await connectSite(context, {
    api,
    key: saved.key,
    live: false,
    older,
    log,
    stripeError: testKeyError,
  });
  const status = await webhookAnswer(context, deps);
  if (status !== 401)
    throw new SetupError(
      `ใส่ค่าแล้วแต่เว็บเดโมยังไม่รับ webhook (ตอบ ${status || 'ไม่ได้'}) รอ 1 นาทีแล้วรันคำสั่งเดิม`,
    );
  log(`✓ เว็บเดโมพร้อมรับการจ่ายเงินทดสอบ: ${config.PUBLIC_APP_URL}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runStripe(process.argv.slice(2));
    process.exit(0);
  } catch (error) {
    console.error(
      error instanceof SetupError
        ? error.message
        : `เชื่อม Stripe กับเว็บเดโมไม่สำเร็จ: ${error.message}`,
    );
    process.exit(error.exit ?? 1);
  }
}
