#!/usr/bin/env node
/**
 * `pnpm staging:setup`: put this shop's TEST site online with almost nothing to copy by hand.
 *
 * It uses the Cloudflare sign-in Wrangler already has and creates what the test site needs: the D1
 * database, three private R2 buckets with CORS, the Turnstile widget, and the random sign-in
 * secret. One page on this computer (http://127.0.0.1, a one-time link) then asks the owner for
 * the two things only they can give:
 *   1. one Cloudflare token for the clip storage (copy, come back, press a button), and
 *   2. permission to send email with Resend (press Allow; the script makes the key itself).
 * After that it creates the tables, builds, deploys, emails the owner their sign-up link, and
 * deploys once more without the one-time owner settings. The owner sets their own password.
 * The first time it also adds the template's sample shop (./samples.mjs), so the site isn't empty.
 *
 * Keys go straight to Cloudflare's encrypted secrets through Wrangler's stdin. They are never
 * printed, put on a command line or written to a file. This command only touches the "staging"
 * environment; the parts the real shop needs too are shared with scripts/production/setup.mjs.
 *
 *   pnpm staging:setup                        say what is done and what is missing (changes nothing)
 *   pnpm staging:setup --yes <site address>   do everything that is missing
 *     --workers-dev <name>   claim <name>.workers.dev when the Cloudflare account has none yet
 *     --account <id>         choose between several Cloudflare accounts
 *     --again r2|resend      ask for that connection again (a key was deleted or leaked)
 *     --reuse-database       use an existing test database that already holds data
 *     --no-samples           start with an empty shop instead of the sample courses
 *     --no-open              print the page address instead of opening a browser
 *
 * Exit codes: 0 done (or plan printed), 1 failed, 2 no shop name yet, 3 sign in to Cloudflare,
 * 4 ran out of time, 5 the account has no workers.dev name, 6 something already uses this name.
 */
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import {
  SetupError,
  cloudflare,
  cloudflareError,
  cloudflareTokenId,
  createResendKey,
  findResendInbox,
  r2KeysWork,
  startResendSignIn,
  wait as realWait,
} from './cloud.mjs';
import {
  CHANGE_OWNER_EMAIL,
  CLOSE_OWNER_LINKS,
  STAGING,
  classifyCloudflareToken,
  classifyResendKey,
  cloudflareTokenUrl,
  corsRules,
  isPlaceholder,
  isWorkerName,
  parseArguments,
  r2Credentials,
  readSettings,
  siteAddress,
  testMailFrom,
  writeSettings,
} from './lib.mjs';
import { openInBrowser, servePage } from './page.mjs';
import { addSamples, remindSamples } from './samples.mjs';
import * as project from './wrangler.mjs';

const R2_NAMES = ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'];
const OWNER_WAIT_MS = 25 * 60_000;

/**
 * The Cloudflare account, address and secrets of one site, read without changing anything. The
 * real shop starts with the name and the account the test site already has.
 */
export async function inspect({ fetch, project, options }, place = STAGING) {
  const config = readSettings(project.readConfig(), place.env);
  const test = readSettings(project.readConfig(), STAGING.env);
  for (const name of ['APP_NAME', 'R2_ACCOUNT_ID'])
    if (isPlaceholder(config[name])) config[name] = test[name];
  if (isPlaceholder(config.APP_NAME) || !isWorkerName(config.name))
    throw new SetupError(
      `ยังไม่มีชื่อร้านภาษาอังกฤษ ให้ตั้ง APP_NAME และ name ในส่วน ${place.env} ของ apps/worker/wrangler.jsonc ก่อน`,
      2,
    );
  const signedIn = await project.wrangler(['whoami', '--json']);
  let user;
  try {
    user = JSON.parse(signedIn.stdout.slice(signedIn.stdout.indexOf('{')));
  } catch {
    user = null;
  }
  if (!user?.loggedIn)
    throw new SetupError('ยังไม่ได้ล็อกอิน Cloudflare รัน wrangler login ก่อน', 3);

  const wanted =
    options.account || (isPlaceholder(config.R2_ACCOUNT_ID) ? '' : config.R2_ACCOUNT_ID);
  const accounts = user.accounts ?? [];
  const account = wanted
    ? accounts.find(({ id }) => id === wanted)
    : accounts.length === 1
      ? accounts[0]
      : null;
  if (!account)
    throw new SetupError(
      wanted
        ? 'Cloudflare ที่ล็อกอินอยู่ไม่ใช่บัญชีที่ร้านนี้ใช้ ให้ล็อกอินให้ตรงบัญชีก่อน'
        : `มีหลายบัญชี Cloudflare เลือกด้วย --account <id>\n${accounts.map(({ id, name }) => `  ${id}  ${name}`).join('\n')}`,
      3,
    );

  const run = (args, input) => project.wrangler(args, { input, accountId: account.id });
  const api = cloudflare({ fetch, getToken: project.tokenSource(run), accountId: account.id });
  const domain = await api('GET', '/workers/subdomain');
  if (!domain.ok && domain.status !== 404 && domain.code !== 10007)
    throw cloudflareError('อ่านชื่อ workers.dev ', domain);
  const subdomain = domain.payload.result?.subdomain ?? '';

  const secrets = await api('GET', `/workers/scripts/${config.name}/secrets`);
  if (!secrets.ok && secrets.status !== 404) throw cloudflareError('อ่านสถานะเว็บ ', secrets);
  return {
    account,
    api,
    config,
    email: user.email ?? '',
    place,
    run,
    secretNames: new Set((secrets.payload.result ?? []).map(({ name }) => name)),
    subdomain,
    workerExists: secrets.ok,
  };
}

/**
 * The owner account in the site's database: 'none', 'pending' (no password yet), 'active', and
 * the email it has.
 */
export async function ownerAccount(api, databaseId) {
  const none = { state: 'none', email: '' };
  if (isPlaceholder(databaseId)) return none;
  const result = await api('POST', `/d1/database/${databaseId}/query`, {
    sql: `SELECT u.role AS role, u.email AS email, a.status AS status FROM "user" u
      LEFT JOIN app_account a ON a.user_id = u.id ORDER BY u.role = 'super_admin' DESC LIMIT 1`,
  });
  // No tables yet, or the database is gone. Any other failure must not look like "no owner".
  if ([400, 404].includes(result.status)) return none;
  if (!result.ok) throw cloudflareError('อ่านบัญชีเจ้าของร้าน ', result);
  const row = result.payload.result?.[0]?.results?.[0];
  if (!row) return none;
  if (row.role !== 'super_admin') return { state: 'other', email: '' };
  return { state: row.status === 'ACTIVE' ? 'active' : 'pending', email: row.email ?? '' };
}

/** A mistyped owner email, corrected while nobody has signed in with it. */
async function correctOwner({ api, config }, { from, to, now, log }) {
  const path = `/d1/database/${config.database_id}/query`;
  const closed = await api('POST', path, {
    sql: CLOSE_OWNER_LINKS,
    params: [new Date(now()).toISOString(), from],
  });
  if (!closed.ok) throw cloudflareError('ปิดลิงก์ของอีเมลเดิม ', closed);
  const changed = await api('POST', path, { sql: CHANGE_OWNER_EMAIL, params: [to, from] });
  if (!changed.ok) throw cloudflareError('แก้อีเมลเจ้าของร้าน ', changed);
  if ((await ownerAccount(api, config.database_id)).email !== to)
    throw new SetupError(
      `แก้อีเมลเจ้าของร้านจาก ${from} ไม่ได้ เพราะบัญชีนั้นเริ่มใช้งานแล้ว หรือร้านมีบัญชีอื่นอยู่แล้ว`,
      6,
    );
  log(`✓ เปลี่ยนอีเมลเจ้าของร้านจาก ${from} เป็น ${to} แล้ว ลิงก์เก่าใช้ไม่ได้อีก`);
}

/**
 * The clip storage of a new site must not be another shop's: names are the same in every copy of
 * the template, and the allowed address of a bucket says whose it is.
 */
async function refuseSharedBuckets({ api, config, place, address }) {
  for (const bucket of mediaBuckets(config)) {
    const cors = await api('GET', `/r2/buckets/${bucket}/cors`);
    if (!cors.ok && cors.status !== 404) {
      if (cors.code === 10042) return; // R2 is off, so there are no buckets. Said further on.
      throw cloudflareError('อ่านที่เก็บคลิป ', cors);
    }
    const origins = (cors.payload.result?.rules ?? []).flatMap(
      (rule) => rule.allowed?.origins ?? [],
    );
    const other = origins.find((origin) => !isPlaceholder(origin) && origin !== address);
    if (other)
      throw new SetupError(
        `ที่เก็บคลิป ${bucket} เป็นของเว็บ ${other} อยู่แล้ว ตั้งชื่อใหม่ให้ครบ 3 ที่ในส่วน ${place.env} ของ wrangler.jsonc ทั้งที่ MEDIA_*_BUCKET และ bucket_name ใน r2_buckets ให้ตรงกัน`,
        6,
      );
  }
}

/** Whether the site is open at this address, seen from this computer. */
export const siteAnswers = ({ fetch }, address) =>
  fetch(`${address}/health/ready`)
    .then((response) => response.ok)
    .catch(() => false);

export function siteReady(config, secretNames, place = STAGING) {
  const sender = place === STAGING ? config.MAIL_TEST_RECIPIENT_EMAIL : config.MAIL_FROM;
  return {
    r2: R2_NAMES.every((name) => secretNames.has(name)),
    resend: secretNames.has('RESEND_API_KEY') && !isPlaceholder(sender),
    resources:
      ![config.database_id, config.TURNSTILE_SITE_KEY, config.PUBLIC_APP_URL].some(isPlaceholder) &&
      secretNames.has('BETTER_AUTH_SECRET') &&
      secretNames.has('TURNSTILE_SECRET_KEY'),
  };
}

async function printPlan(context, log) {
  const { config, subdomain, secretNames, api } = context;
  if (!subdomain)
    throw new SetupError(
      'บัญชี Cloudflare นี้ยังไม่มีชื่อ .workers.dev ตั้งได้ด้วย --workers-dev <ชื่อ> (a-z 0-9 และ -)',
      5,
    );
  const ready = siteReady(config, secretNames);
  const { state: owner } = await ownerAccount(api, config.database_id);
  const mark = (done) => (done ? '✓' : '·');
  const address = siteAddress(config.name, subdomain);
  log(
    [
      `เว็บเดโมของ ${config.APP_NAME}: ${address}`,
      `${mark(ready.resources)} ฐานข้อมูล ที่เก็บคลิป ตัวกันบอท รหัสสุ่ม (สร้างให้เอง)`,
      `${mark(ready.r2)} โทเค็น Cloudflare สำหรับอัปคลิป (เจ้าของร้านก๊อปวาง 1 ครั้ง)`,
      `${mark(ready.resend)} อีเมลผ่าน Resend (เจ้าของร้านกด Allow)`,
      `${mark(owner === 'active')} บัญชีเจ้าของร้าน (เจ้าของร้านตั้งรหัสผ่านจากอีเมล)`,
      `${mark(secretNames.has('STRIPE_SECRET_KEY') && secretNames.has('STRIPE_WEBHOOK_SECRET'))} Stripe โหมดทดสอบ (pnpm staging:stripe)`,
      ready.resources && ready.r2 && ready.resend && owner === 'active'
        ? 'ครบแล้ว ขึ้นเวอร์ชันใหม่ด้วย pnpm build แล้ว wrangler deploy --env staging ได้เลย'
        : `เริ่มทำต่อ: pnpm staging:setup --yes ${address}`,
    ].join('\n'),
  );
}

/**
 * The database, the clip storage, the bot check and the random secret. Everything that exists is
 * kept. `context.mayMove` allows a new address while the old one was never online.
 */
/**
 * Stripe cannot fetch pictures from this computer, so the local shop's test payment page borrows
 * the demo site's logo and course pictures. Shops whose wrangler.jsonc predates the setting keep
 * a payment page without pictures, as before.
 */
function showDemoPicturesLocally(project, address) {
  const text = project.readConfig();
  let next;
  try {
    next = writeSettings(text, 'local', { CHECKOUT_IMAGE_SITE_URL: address });
  } catch {
    return; // No CHECKOUT_IMAGE_SITE_URL in the local section: an older shop.
  }
  if (next !== text) project.writeConfig(next);
}

export async function createResources(context, deps) {
  const { api, account, config, place, secretNames, address } = context;
  const { project, options, log } = deps;
  const save = (values) => {
    project.writeConfig(writeSettings(project.readConfig(), place.env, values));
    Object.assign(config, values);
  };

  // A site is ours once its address is in wrangler.jsonc. Never write over another project.
  if (isPlaceholder(config.PUBLIC_APP_URL)) {
    if (context.workerExists)
      throw new SetupError(
        `มีเว็บชื่อ ${config.name} อยู่แล้วในบัญชี Cloudflare นี้ ตั้งชื่ออื่นใน name ของส่วน ${place.env} ก่อน`,
        6,
      );
    await refuseSharedBuckets(context);
  } else if (config.PUBLIC_APP_URL.replace(/\/$/, '') !== address && !context.mayMove) {
    throw new SetupError(
      `ร้านนี้เคยตั้งที่อยู่ไว้เป็น ${config.PUBLIC_APP_URL} ไม่ตรงกับ ${address} ตรวจส่วน ${place.env} ใน wrangler.jsonc ก่อน`,
      6,
    );
  }

  if (isPlaceholder(config.database_id)) {
    const found = await api(
      'GET',
      `/d1/database?name=${encodeURIComponent(config.database_name)}&per_page=100`,
    );
    if (!found.ok) throw cloudflareError('อ่านรายชื่อฐานข้อมูล ', found);
    const existing = (found.payload.result ?? []).find(({ name }) => name === config.database_name);
    let id = existing?.uuid;
    if (id && !options['reuse-database']) {
      const detail = await api('GET', `/d1/database/${id}`);
      if (!detail.ok || detail.payload.result?.num_tables !== 0)
        throw new SetupError(
          `มีฐานข้อมูล ${config.database_name} ที่มีข้อมูลอยู่แล้ว ถ้าเป็นของร้านนี้ ให้เพิ่ม --reuse-database ถ้าเป็นของอีกร้าน ให้เปลี่ยนชื่อ database_name`,
          6,
        );
    }
    if (!id) {
      const created = await api('POST', '/d1/database', { name: config.database_name });
      if (!created.ok) throw cloudflareError('สร้างฐานข้อมูล ', created);
      id = created.payload.result.uuid;
    }
    save({ database_id: id });
  }
  save({ APP_NAME: config.APP_NAME, PUBLIC_APP_URL: address, R2_ACCOUNT_ID: account.id });
  if (place === STAGING) showDemoPicturesLocally(project, address);
  if (place === STAGING && isPlaceholder(config.MAIL_FROM))
    save({ MAIL_FROM: testMailFrom(config.APP_NAME) });
  log('✓ ฐานข้อมูล');

  const cors = corsRules(project.readCors(place.env), address);
  for (const bucket of mediaBuckets(config)) {
    const found = await api('GET', `/r2/buckets/${bucket}`);
    if (!found.ok) {
      const created =
        found.status === 404 ? await api('POST', '/r2/buckets', { name: bucket }) : found;
      if (created.code === 10042)
        throw new SetupError(
          'บัญชี Cloudflare นี้ยังไม่ได้เปิดใช้ R2 เปิดที่ https://dash.cloudflare.com/?to=/:account/r2/overview แล้วรันคำสั่งเดิม',
        );
      if (!created.ok) throw cloudflareError('สร้างที่เก็บคลิป ', created);
    }
    const allowed = await api('PUT', `/r2/buckets/${bucket}/cors`, cors);
    if (!allowed.ok) throw cloudflareError('ตั้งค่าที่เก็บคลิป ', allowed);
  }
  log('✓ ที่เก็บคลิปและไฟล์ 3 ที่ (ส่วนตัวทั้งหมด)');

  const secrets = {};
  const { hostname } = new URL(address);
  const widgets = '/challenges/widgets';
  const own = `${widgets}/${config.TURNSTILE_SITE_KEY}`;
  const known = !isPlaceholder(config.TURNSTILE_SITE_KEY);
  const needsSecret = !known || !secretNames.has('TURNSTILE_SECRET_KEY');
  let widget = known
    ? await api('GET', own)
    : await api('POST', widgets, { name: config.name, domains: [hostname], mode: 'managed' });
  // Looked at on every run: an interrupted change of address may have left the old one here.
  const domains = widget.payload.result?.domains ?? [];
  if (known && widget.ok && !domains.includes(hostname))
    widget = await api('PUT', own, {
      name: widget.payload.result.name ?? config.name,
      domains: context.mayMove ? [hostname] : [...domains, hostname],
      mode: widget.payload.result.mode ?? 'managed',
    });
  // A widget made by hand in another account can't be read here; the shop has its secret already.
  if (!widget.ok && (needsSecret || widget.status !== 404))
    throw cloudflareError('ตั้งตัวกันบอท ', widget);
  if (needsSecret) {
    if (!widget.payload.result?.secret) throw cloudflareError('สร้างตัวกันบอท ', widget);
    secrets.TURNSTILE_SECRET_KEY = widget.payload.result.secret;
    save({ TURNSTILE_SITE_KEY: widget.payload.result.sitekey });
  }
  // Never replaced: changing it signs everyone out and breaks links already in an inbox.
  if (!secretNames.has('BETTER_AUTH_SECRET'))
    secrets.BETTER_AUTH_SECRET = randomBytes(48).toString('base64url');
  await storeSecrets(context, secrets);
  log('✓ ตัวกันบอท (Turnstile) และรหัสสุ่มของร้าน');
  return save;
}

export const mediaBuckets = (config) => [
  config.MEDIA_MASTER_BUCKET,
  config.MEDIA_DELIVERY_BUCKET,
  config.MEDIA_FILES_BUCKET,
];

/** Send secrets to one site through Wrangler's stdin. */
export async function storeSecrets({ place, run, secretNames }, secrets) {
  if (!Object.keys(secrets).length) return;
  const result = await run(['secret', 'bulk', '--env', place.env], JSON.stringify(secrets));
  if (!result.ok) throw new SetupError('ใส่รหัสลับใน Cloudflare ไม่สำเร็จ ลองอีกครั้ง');
  for (const name of Object.keys(secrets)) secretNames.add(name);
}

/** Check a pasted Cloudflare token, derive the clip storage keys from it and store them. */
export async function connectStorage(context, { fetch, log, project }, raw) {
  const token = classifyCloudflareToken(raw);
  if (!token.ok) throw new SetupError(token.message);
  const accountId = context.account.id;
  const id = await cloudflareTokenId(fetch, accountId, token.value);
  if (!id)
    throw new SetupError('Cloudflare ไม่รู้จักโทเค็นนี้ กด Copy ในหน้า Cloudflare แล้วลองใหม่');
  const credentials = r2Credentials(id, token.value);
  const works = await r2KeysWork({
    fetch,
    AwsClient: await project.awsClient(),
    accountId,
    credentials,
    buckets: mediaBuckets(context.config),
  });
  if (!works)
    throw new SetupError(
      'โทเค็นนี้เก็บคลิปไม่ได้ ให้สร้างใหม่จากปุ่มในหน้านี้ โดยไม่แก้ค่าที่ตั้งไว้ให้',
    );
  await storeSecrets(context, credentials);
  log('✓ เชื่อมที่เก็บคลิปแล้ว (ไม่แสดงค่า)');
  return token.value;
}

/**
 * Ask the site to create the owner and send the email now. Without an answer (an older shop, or an
 * address that has not reached this computer) the site's own schedule does it within 15 minutes.
 */
async function askForOwner({ fetch }, address, approvalId) {
  await fetch(`${address}/api/setup/owner`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ approvalId }),
    signal: AbortSignal.timeout(30_000),
  }).catch(() => undefined);
}

/**
 * Tables, build, deploy, the owner's email, and a clean deploy at the end. `beforeDeploy` runs
 * right before the site goes online. A new domain can take a while to reach this computer, so the
 * real shop (`slowAddress`) sends the owner's email first and looks at the address again after.
 */
export async function putOnline(
  context,
  deps,
  task,
  { ownerEmail = context.config.MAIL_TEST_RECIPIENT_EMAIL, beforeDeploy, slowAddress } = {},
) {
  const { api, config, place, run, address } = context;
  const { project, log, wait, now } = deps;
  const must = async (id, label, action) => {
    task(id, 'doing');
    const result = await action();
    if (!result.ok) {
      log(project.tail(result));
      throw new SetupError(`${label}ไม่สำเร็จ`);
    }
    task(id, 'done');
    log(`✓ ${label}`);
  };
  const deploy = (extra = []) => run(['deploy', '--env', place.env, ...extra]);
  const opens = async (attempts) => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt) await wait(5_000);
      if (!(await siteAnswers(deps, address))) continue;
      task('open', 'done');
      log(`✓ เว็บเปิดได้แล้ว: ${address}`);
      return true;
    }
    return false;
  };
  const lastLook = async () => {
    log(`· รอให้โดเมนใหม่มาถึงเครื่องนี้: ${address}`);
    if (await opens(180)) return;
    throw new SetupError(
      `ร้านขึ้นแล้ว แต่เครื่องนี้ยังเปิด ${address} ไม่ได้ โดเมนใหม่อาจใช้เวลาถึง 1 ชั่วโมง ลองเปิดจากมือถือโดยปิด Wi-Fi แล้วรันคำสั่งเดิมอีกครั้งทีหลัง`,
      4,
    );
  };

  await must('tables', 'สร้างตารางในฐานข้อมูล', () =>
    run(['d1', 'migrations', 'apply', config.database_name, '--remote', '--env', place.env]),
  );
  await must('build', 'ประกอบเว็บ', () => project.buildShop());

  const { state: owner, email: waiting } = await ownerAccount(api, config.database_id);
  const needsOwner = owner === 'none' || owner === 'pending';
  if (owner === 'pending' && waiting && waiting !== ownerEmail.toLowerCase())
    await correctOwner(context, { from: waiting, to: ownerEmail.toLowerCase(), now, log });
  const approval = `setup-${randomBytes(12).toString('hex')}`;
  const ownerSettings = () => [
    '--var',
    `OWNER_BOOTSTRAP_EMAIL:${ownerEmail}`,
    '--var',
    `OWNER_BOOTSTRAP_APPROVAL_ID:${approval}`,
    '--var',
    `OWNER_BOOTSTRAP_EXPIRES_AT:${new Date(now() + 50 * 60_000).toISOString()}`,
  ];

  // True while no one-time owner settings are on the site.
  let clean = true;
  try {
    await must('deploy', 'ขึ้นเว็บ', async () => {
      await beforeDeploy?.();
      clean = !needsOwner;
      return deploy(needsOwner ? ownerSettings() : []);
    });
    task('open', 'doing');
    const open = await opens(30);
    if (!open && !slowAddress)
      throw new SetupError(`ขึ้นเว็บแล้วแต่ ${address} ยังไม่ตอบ รอ 2–3 นาทีแล้วรันคำสั่งเดิม`);

    if (!needsOwner) {
      task('owner', 'done');
      if (!open) await lastLook();
      return owner;
    }
    task('owner', 'doing');
    log('· กำลังสร้างบัญชีเจ้าของร้านและส่งอีเมล (ร้านรุ่นก่อนใช้เวลา 5–15 นาที ไม่ต้องทำอะไร)');
    const until = now() + OWNER_WAIT_MS;
    let status = '';
    for (let first = true; now() < until && status !== 'SENT'; first = false) {
      if (!first) await wait(10_000);
      if (!clean) await askForOwner(deps, address, approval);
      const result = await api('POST', `/d1/database/${config.database_id}/query`, {
        sql: 'SELECT status FROM communication_job WHERE logical_key = ?',
        params: [`first-owner:${approval}:communication`],
      });
      status = result.payload.result?.[0]?.results?.[0]?.status ?? status;
      // The account exists: take the one-time settings off the site before anything else.
      if (status && !clean) clean = (await deploy()).ok;
    }
    if (status !== 'SENT')
      throw new SetupError(
        'เว็บขึ้นแล้ว แต่อีเมลเปิดบัญชียังไม่ออก รันคำสั่งเดิมอีกครั้งได้เลย',
        4,
      );
    task('owner', 'done');
    log(`✓ ส่งอีเมลเปิดบัญชีเจ้าของร้านไปที่ ${ownerEmail}`);
    if (!open) await lastLook();
    return 'pending';
  } finally {
    if (!clean && !(await deploy()).ok)
      log(
        '! ยังเอาค่าชั่วคราวของเจ้าของร้านออกไม่ได้ (หมดอายุเองใน 1 ชั่วโมง) รันคำสั่งเดิมอีกครั้ง',
      );
  }
}

/**
 * @param {string[]} argv
 * @param {Partial<{ fetch: typeof fetch, log: (line: string) => void, project: typeof project,
 *   openBrowser: (url: string) => void, wait: (ms: number) => Promise<void>, now: () => number }>} [overrides]
 */
export async function runSetup(argv, overrides = {}) {
  const deps = {
    fetch: globalThis.fetch,
    log: console.log,
    now: Date.now,
    openBrowser: openInBrowser,
    project,
    wait: realWait,
    ...overrides,
  };
  const { fetch, log } = deps;
  const options = parseArguments(argv, {
    flags: ['no-open', 'no-samples', 'reuse-database'],
    values: ['yes', 'account', 'workers-dev', 'again'],
  });
  deps.options = options;

  const context = await inspect(deps, STAGING);
  const { api, config } = context;
  if (!context.subdomain && options['workers-dev']) {
    if (!isWorkerName(options['workers-dev']))
      throw new SetupError('ชื่อ .workers.dev ใช้ได้แค่ a-z 0-9 และ -', 5);
    const claimed = await api('PUT', '/workers/subdomain', { subdomain: options['workers-dev'] });
    if (!claimed.ok)
      throw new SetupError(
        `ใช้ชื่อ ${options['workers-dev']}.workers.dev ไม่ได้ (อาจมีคนใช้แล้ว) ลองชื่ออื่น`,
        5,
      );
    context.subdomain = claimed.payload.result.subdomain;
    log(`✓ ตั้งชื่อ ${context.subdomain}.workers.dev แล้ว`);
  }
  if (!options.yes) return printPlan(context, log);
  context.address = siteAddress(config.name, context.subdomain);
  if (!context.subdomain || options.yes.replace(/\/$/, '') !== context.address) {
    await printPlan(context, log);
    throw new SetupError('ที่อยู่หลัง --yes ไม่ตรงกับที่อยู่ของเว็บเดโม ยังไม่ได้ทำอะไร');
  }

  log(`ตั้งเว็บเดโม ${context.address}`);
  const save = await createResources(context, deps);
  const ready = siteReady(config, context.secretNames);

  const page = await servePage({
    shopName: config.APP_NAME,
    address: context.address,
    tokenUrl: cloudflareTokenUrl(context.account.id, config.name),
    need: {
      r2: !ready.r2 || options.again === 'r2',
      resend: !ready.resend || options.again === 'resend',
    },
    onCloudflareToken: (raw) => connectStorage(context, deps, raw),
    startResend: (redirectUri) => startResendSignIn(fetch, redirectUri, config.APP_NAME),
    finishResend: async (signIn, code) =>
      connectResend(await createResendKey(fetch, signIn, code, `${config.name} test shop`)),
    onResendKey(raw) {
      const key = classifyResendKey(raw);
      if (!key.ok) throw new SetupError(key.message);
      return connectResend(key.value);
    },
  });
  async function connectResend(key) {
    const known = isPlaceholder(config.MAIL_TEST_RECIPIENT_EMAIL)
      ? context.email
      : config.MAIL_TEST_RECIPIENT_EMAIL;
    const inbox = await findResendInbox(fetch, {
      key,
      from: config.MAIL_FROM,
      guess: known || 'owner@example.com',
      shopName: config.APP_NAME,
    });
    await storeSecrets(context, { RESEND_API_KEY: key });
    save({ MAIL_TEST_RECIPIENT_EMAIL: inbox });
    log(`✓ เชื่อมอีเมลแล้ว เว็บเดโมจะส่งทุกฉบับไปที่ ${inbox}`);
    return inbox;
  }

  try {
    log(
      `หน้าเชื่อมบัญชี: ${page.url}\n(วางโทเค็นในหน้านี้เท่านั้น ไม่ต้องวางในแชต ใช้ได้ 60 นาที)`,
    );
    if (!options['no-open']) deps.openBrowser(page.url);
    await page.connected;
    const { state: before } = await ownerAccount(api, config.database_id);
    const owner = await putOnline(context, deps, page.task);
    // Only before the owner has signed in: samples they removed later must not come back.
    if (before !== 'active' && !options['no-samples'])
      await addSamples(context, deps).catch((error) =>
        log(
          `! ${error.message}\n  เว็บใช้งานได้แล้ว ใส่ร้านตัวอย่างทีหลังได้ด้วย pnpm staging:samples add`,
        ),
      );
    // A reminder only: the release is done whatever this finds.
    else if (before === 'active') await remindSamples(context, deps).catch(() => false);
    await page.finish({ email: config.MAIL_TEST_RECIPIENT_EMAIL, owner });
    log(
      owner === 'active'
        ? `เสร็จแล้ว: ${context.address}`
        : `เสร็จแล้ว: ${context.address}\nให้เจ้าของร้านเปิดอีเมลที่ ${config.MAIL_TEST_RECIPIENT_EMAIL} กดลิงก์ แล้วตั้งรหัสผ่านเอง`,
    );
  } catch (error) {
    await page.fail(error instanceof SetupError ? error.message : 'มีบางอย่างไม่สำเร็จ');
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runSetup(process.argv.slice(2));
    process.exit(0);
  } catch (error) {
    console.error(
      error instanceof SetupError ? error.message : `ตั้งเว็บเดโมไม่สำเร็จ: ${error.message}`,
    );
    process.exit(error.exit ?? 1);
  }
}
