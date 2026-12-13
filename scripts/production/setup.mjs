#!/usr/bin/env node
/**
 * `pnpm production:setup`: open the REAL shop on the owner's own domain, the same easy way as the
 * test site. It creates a second, separate set of everything (database, buckets, bot check,
 * random secret; nothing is shared with the test site) and one page on this computer asks for:
 *   1. one Cloudflare token (copy, come back, press a button): clip storage and the domain's DNS,
 *   2. permission in Resend (press Allow): the script adds mail.<domain>, puts its DNS records in
 *      Cloudflare, waits until Resend has verified them and makes a key that can only send email.
 * Then it creates the tables, builds, connects the domain, deploys, emails the owner their
 * sign-up link, and deploys once more without the one-time owner settings.
 *
 * DNS records that exist are never changed or removed. A domain that already shows a website is
 * refused. Keys are never printed, put on a command line or written to a file.
 *
 *   pnpm production:setup --domain <domain>       say what would happen (changes nothing)
 *   pnpm production:setup --yes https://<domain>  do everything that is missing, and deploy
 *     --owner <email>       the owner's email; needed until the owner account is active
 *                           (default: the address the test site sends to). Run again with the
 *                           right one to correct a mistyped email before it was used
 *     --account <id>        choose between several Cloudflare accounts
 *     --again r2|resend     ask for that connection again (a key was deleted or leaked)
 *     --reuse-database      use an existing production database that already holds data
 *     --no-open             print the page address instead of opening a browser
 *
 * Exit codes: 0 done (or plan printed), 1 failed, 2 no shop name yet, 3 sign in to Cloudflare,
 * 4 ran out of time, 6 something already uses this name or domain, 9 no domain that is ready,
 * 10 the owner's email is missing.
 */
import { pathToFileURL } from 'node:url';

import {
  SetupError,
  cloudflare,
  cloudflareError,
  connectedTo,
  listAll,
  newSendingKey,
  openResend,
  resendDomain,
  resendDomainVerified,
  sendFirstEmail,
  startResendSignIn,
  wait as realWait,
} from '../staging/cloud.mjs';
import {
  PRODUCTION,
  classifyResendKey,
  cloudflareTokenUrl,
  domainName,
  isPlaceholder,
  mailFrom,
  parseArguments,
  planDnsRecords,
  readDomainRoutes,
  readStaging,
  recordHost,
  sampleLeftovers,
  websiteRecords,
  wildcardRecords,
  writeDomainRoute,
  zoneOf,
} from '../staging/lib.mjs';
import { SITE_TASKS, openInBrowser, servePage } from '../staging/page.mjs';
import {
  connectStorage,
  createResources,
  inspect,
  mediaBuckets,
  ownerAccount,
  putOnline,
  siteAnswers,
  siteReady,
  storeSecrets,
} from '../staging/setup.mjs';
import * as project from '../staging/wrangler.mjs';

const MAIL_WAIT_MS = 40 * 60_000;
const isEmail = (value) => /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+$/.test(value);

/** The domain the owner chose, in this Cloudflare account and switched on. */
async function chooseDomain({ api, account, config }, options) {
  const saved = isPlaceholder(config.PUBLIC_APP_URL) ? '' : config.PUBLIC_APP_URL;
  const asked = options.yes ?? options.domain ?? saved;
  const hostname = domainName(asked);
  const zones = await listAll(
    api,
    `/zones?account.id=${encodeURIComponent(account.id)}`,
    'อ่านรายชื่อโดเมน ',
  );
  const describe = ({ name, status, name_servers: servers }) =>
    status === 'active'
      ? `  ${name}  พร้อมใช้`
      : `  ${name}  ยังไม่พร้อม ให้ตั้ง Nameserver ที่ร้านขายโดเมนเป็น ${(servers ?? []).join(' และ ')}`;
  const list = zones.length
    ? `โดเมนในบัญชี Cloudflare นี้:\n${zones.map(describe).join('\n')}`
    : 'บัญชี Cloudflare นี้ยังไม่มีโดเมน\n  ซื้อใหม่: https://dash.cloudflare.com/?to=/:account/domains/register\n  ใช้โดเมนที่มีอยู่แล้ว: https://dash.cloudflare.com/?to=/:account/add-site';
  if (!hostname)
    throw new SetupError(
      `${asked ? `${asked} ไม่ใช่ชื่อโดเมน` : 'ยังไม่ได้เลือกโดเมนของร้านจริง'} บอกด้วย --domain <โดเมน>\n${list}`,
      9,
    );
  const zone = zoneOf(hostname, zones);
  if (!zone) throw new SetupError(`${hostname} ไม่ได้อยู่ในบัญชี Cloudflare นี้\n${list}`, 9);
  if (zone.status !== 'active')
    throw new SetupError(
      `โดเมนนี้ยังไม่พร้อม รอจนสถานะใน Cloudflare เป็น Active แล้วรันคำสั่งเดิม\n${describe(zone)}`,
      9,
    );
  return { hostname, zone, sender: `mail.${zone.name}` };
}

/**
 * wrangler.jsonc may already list addresses. The next deploy connects all of them, and Wrangler
 * takes over their DNS without asking, so an address nobody checked stops the setup here.
 */
async function checkRoutes({ api, config, hostname }, routes, old) {
  const listed = routes.some(({ pattern, custom }) => custom && pattern === hostname);
  for (const { pattern, custom } of routes) {
    if (custom && pattern === hostname) continue;
    if (!listed && custom && pattern === old) continue; // Replaced by the new domain.
    if (listed && (!custom || (await connectedTo(api, pattern)) === config.name)) continue;
    throw new SetupError(
      `routes ในส่วน production ของ wrangler.jsonc มี ${pattern} อยู่ด้วย ระบบไม่ผูกหรือลบให้เอง ให้เหลือแค่ ${hostname} ก่อน แล้วค่อยเพิ่มที่อยู่อื่นหลังร้านเปิดแล้ว`,
      6,
    );
  }
}

/** What is there already and what is missing, read without changing anything. */
async function readState(context, deps, testConfig) {
  const { options } = deps;
  const { api, config, secretNames } = context;
  Object.assign(context, await chooseDomain(context, options));
  context.address = `https://${context.hostname}`;

  const shared = ['name', 'database_name'].find((name) => config[name] === testConfig[name]);
  if (shared || mediaBuckets(config).some((name) => mediaBuckets(testConfig).includes(name)))
    throw new SetupError(
      'ส่วน production ใน wrangler.jsonc ใช้ชื่อเดียวกับเว็บเดโม ร้านจริงต้องแยกฐานข้อมูลและที่เก็บคลิป ตั้งชื่อให้ต่างกันก่อน',
      6,
    );

  const service = await connectedTo(api, context.hostname);
  if (service && service !== config.name)
    throw new SetupError(
      `${context.hostname} ผูกกับเว็บ ${service} ในบัญชีนี้อยู่แล้ว เลือกโดเมนย่อยอื่น เช่น learn.${context.zone.name}`,
      6,
    );
  context.connected = Boolean(service);

  const owner = await ownerAccount(api, config.database_id);
  const old = isPlaceholder(config.PUBLIC_APP_URL) ? '' : domainName(config.PUBLIC_APP_URL);
  if (old && old !== context.hostname) {
    // Open at the old address in any way: moving would break uploads and sign-in forms there.
    if (
      owner.state === 'active' ||
      (await connectedTo(api, old)) === config.name ||
      (await siteAnswers(deps, `https://${old}`))
    )
      throw new SetupError(
        `ร้านจริงเปิดอยู่ที่ ${old} แล้ว คำสั่งนี้ไม่ย้ายที่อยู่ของร้านที่เปิดแล้ว ยังไม่ได้เปลี่ยนอะไร`,
        6,
      );
    context.mayMove = true;
  }
  await checkRoutes(context, readDomainRoutes(deps.project.readConfig()), old);

  const asked = (options.owner ?? '').trim().toLowerCase();
  if (owner.state === 'active' && asked && owner.email && asked !== owner.email)
    throw new SetupError(
      `เจ้าของร้านใช้อีเมล ${owner.email} และตั้งรหัสผ่านแล้ว คำสั่งนี้ไม่เปลี่ยนให้ รันใหม่โดยไม่ใส่ --owner`,
      6,
    );
  const suggested = isPlaceholder(testConfig.MAIL_TEST_RECIPIENT_EMAIL)
    ? ''
    : testConfig.MAIL_TEST_RECIPIENT_EMAIL;
  context.owner = owner.state;
  context.ownerEmail = asked || owner.email || suggested.trim().toLowerCase();
  context.waitingOwner = owner.state === 'pending' ? owner.email : '';
  context.ready = siteReady(config, secretNames, PRODUCTION);
}

function printPlan({ config, secretNames, ready, ...context }, log) {
  const mark = (done) => (done ? '✓' : '·');
  const sender = isPlaceholder(config.MAIL_FROM) ? `hello@${context.sender}` : config.MAIL_FROM;
  const owner = context.owner === 'active';
  const complete =
    ready.resources && ready.r2 && ready.resend && context.connected && owner && !context.mayMove;
  log(
    [
      `ร้านจริงของ ${config.APP_NAME}: ${context.address}`,
      `${mark(context.connected)} โดเมน ${context.hostname} (ผูกให้เอง ไม่แก้หรือลบ DNS เดิม)`,
      `${mark(ready.resources)} ฐานข้อมูล ที่เก็บคลิป ตัวกันบอท รหัสสุ่ม ชุดใหม่แยกจากเว็บเดโม (สร้างให้เอง)`,
      `${mark(ready.r2 && context.connected)} โทเค็น Cloudflare (เจ้าของร้านก๊อปวาง 1 ครั้ง)`,
      `${mark(ready.resend)} ลูกค้าได้อีเมลจาก ${sender} (เจ้าของร้านกด Allow ใน Resend)`,
      `${mark(owner)} บัญชีเจ้าของร้าน: ${context.ownerEmail || 'ยังไม่รู้อีเมล ใส่ --owner <อีเมล>'}${context.waitingOwner && context.waitingOwner !== context.ownerEmail ? ` (แทน ${context.waitingOwner} ที่ยังไม่ได้เปิดใช้)` : ''}`,
      `${mark(secretNames.has('STRIPE_SECRET_KEY') && secretNames.has('STRIPE_WEBHOOK_SECRET'))} Stripe โหมดจริง (${PRODUCTION.stripe})`,
      complete
        ? 'ครบแล้ว ขึ้นเวอร์ชันใหม่ด้วย pnpm build แล้ว wrangler deploy --env production ได้เลย'
        : `ถ้าโดเมนและอีเมลข้างบนถูกต้อง เริ่มด้วย: ${PRODUCTION.setup} --yes ${context.address}${owner ? '' : ` --owner ${context.ownerEmail || '<อีเมล>'}`}`,
    ].join('\n'),
  );
}

/** The domain's DNS records, read and added with the token the owner pasted. */
function dnsOf({ zone, account }, fetch, token) {
  const api = cloudflare({ fetch, getToken: async () => token, accountId: account.id });
  const refused = () =>
    new SetupError(
      `โทเค็นนี้ดูแล DNS ของ ${zone.name} ไม่ได้ ให้สร้างใหม่จากปุ่มในหน้านี้ โดยไม่แก้ค่าที่ตั้งไว้ให้`,
    );
  return {
    async list() {
      try {
        return await listAll(api, `/zones/${zone.id}/dns_records`, 'อ่าน DNS ');
      } catch (error) {
        throw error.exit === 3 ? refused() : error;
      }
    },
    async add(record) {
      const result = await api('POST', `/zones/${zone.id}/dns_records`, record);
      if (result.ok) return;
      throw [401, 403].includes(result.status) ? refused() : cloudflareError('เพิ่ม DNS ', result);
    },
  };
}

const showRecord = ({ type, name, content }) => `${type} ${name} → ${String(content).slice(0, 60)}`;

/**
 * Wrangler replaces existing DNS records without asking when no one is at the keyboard, so this
 * looks first. Once the domain is connected to this shop, its record is the shop's own.
 */
async function domainIsFree({ connected, hostname, zone }, dns, log) {
  if (connected) return;
  const records = await dns.list();
  const used = websiteRecords(hostname, records);
  if (!used.length) {
    const [wildcard] = wildcardRecords(hostname, records);
    if (wildcard && log)
      log(
        `· โดเมนนี้มี ${showRecord(wildcard)} อยู่ ไม่ได้แก้ ร้านจะใช้เฉพาะชื่อ ${hostname} ชื่ออื่นไปที่เดิม`,
      );
    return;
  }
  throw new SetupError(
    `${hostname} มี DNS ที่ชี้ไปที่อื่นอยู่แล้ว (${used.map(showRecord).join(', ')}) ระบบจะไม่ทับให้ ใช้โดเมนย่อยแทน เช่น learn.${zone.name} หรือถ้าไม่ใช้เว็บเดิมแล้ว ให้ลบ record นี้เองใน Cloudflare แล้วกดเชื่อมอีกครั้ง`,
    6,
  );
}

/** Add the records Resend needs. All of them are checked before the first one is added. */
async function addSenderRecords({ sender, zone, config }, dns, records, log) {
  const wanted = records
    .filter(
      ({ record, type }) => !/tracking|receiving/i.test(record ?? '') && type && type !== 'NS',
    )
    .map(({ type, name, value, priority }) => ({
      type,
      name: recordHost(name, sender, zone.name),
      content: type === 'TXT' ? `"${value.replace(/^"|"$/g, '')}"` : value,
      ttl: 1,
      ...(type === 'MX' ? { priority: priority ?? 10 } : {}),
      ...(type === 'CNAME' ? { proxied: false } : {}),
      comment: `Resend: ${config.name}`,
    }));
  const { missing, conflicts } = planDnsRecords(wanted, await dns.list());
  if (conflicts.length)
    throw new SetupError(
      `DNS ของ ${sender} มีค่าอื่นอยู่แล้ว (${conflicts.map(showRecord).join(', ')}) ระบบจะไม่ทับให้ ตรวจใน Cloudflare ว่ายังใช้อยู่ไหมก่อน`,
      6,
    );
  for (const record of missing) await dns.add(record);
  log(
    missing.length
      ? `✓ เพิ่ม DNS ของ ${sender} ให้แล้ว ${missing.length} รายการ`
      : `✓ DNS ของ ${sender} ครบอยู่แล้ว`,
  );
}

/**
 * @param {string[]} argv
 * @param {Partial<{ fetch: typeof fetch, log: (line: string) => void, project: typeof project,
 *   openBrowser: (url: string) => void, wait: (ms: number) => Promise<void>, now: () => number }>} [overrides]
 */
export async function runProduction(argv, overrides = {}) {
  const deps = {
    fetch: globalThis.fetch,
    log: console.log,
    now: Date.now,
    openBrowser: openInBrowser,
    project,
    wait: realWait,
    ...overrides,
  };
  const { fetch, log, now, wait } = deps;
  const options = parseArguments(argv, {
    flags: ['no-open', 'reuse-database'],
    values: ['yes', 'domain', 'owner', 'account', 'again'],
  });
  deps.options = options;

  const context = await inspect(deps, PRODUCTION);
  const { config } = context;
  await readState(context, deps, readStaging(deps.project.readConfig()));
  const samples = sampleLeftovers(deps.project.readShop());
  if (samples.length)
    log(
      `! shop.config.json ยังเป็นของตัวอย่าง: ${samples.join(', ')} เปลี่ยนเป็นของร้านก่อนให้ลูกค้าเข้า`,
    );
  if (!options.yes) return printPlan(context, log);
  const { hostname, sender, ownerEmail, ready } = context;
  if (context.owner !== 'active' && !isEmail(ownerEmail))
    throw new SetupError(
      'ยังไม่รู้อีเมลของเจ้าของร้านจริง ใส่ --owner <อีเมล> (ใช้รับลิงก์ตั้งรหัสผ่าน)',
      10,
    );

  log(`เปิดร้านจริง ${context.address}`);
  const save = await createResources(context, deps);

  let dns = null;
  let mail = null;
  async function useSender(key) {
    const from = mailFrom(config.APP_NAME, `hello@${sender}`);
    await sendFirstEmail(fetch, {
      key,
      from,
      to: ownerEmail || 'delivered@resend.dev',
      shopName: config.APP_NAME,
      wait,
    });
    await storeSecrets(context, { RESEND_API_KEY: key });
    save({ MAIL_FROM: from });
    log(`✓ ร้านส่งอีเมลจาก ${from} ได้แล้ว`);
  }
  /** What goes wrong on the page is also worth a line for the assistant who reads this output. */
  const reported =
    (action) =>
    async (...args) => {
      try {
        return await action(...args);
      } catch (error) {
        if (error instanceof SetupError) log(`! ${error.message}`);
        throw error;
      }
    };

  const needMail = !ready.resend || options.again === 'resend';
  const page = await servePage({
    shopName: config.APP_NAME,
    address: context.address,
    place: PRODUCTION,
    sender,
    tokenUrl: cloudflareTokenUrl(context.account.id, config.name, { dns: true }),
    need: {
      // The same token looks after the DNS, so it is needed until domain and email are done.
      r2: !ready.r2 || !context.connected || needMail || options.again === 'r2',
      resend: needMail,
    },
    tasks: needMail ? ['mail', ...SITE_TASKS] : SITE_TASKS,
    onCloudflareToken: reported(async (raw) => {
      const pasted = dnsOf(context, fetch, await connectStorage(context, deps, raw));
      await domainIsFree(context, pasted, log);
      dns = pasted;
    }),
    startResend: (redirectUri) => startResendSignIn(fetch, redirectUri, config.APP_NAME),
    finishResend: reported(async (signIn, code) => {
      const resend = await openResend(fetch, signIn, code, now);
      try {
        const domain = await resendDomain(resend, sender);
        await addSenderRecords(context, dns, domain.records ?? [], log);
        mail = { resend, id: domain.id };
      } catch (error) {
        await resend.close();
        throw error;
      }
    }),
    onResendKey: reported(async (raw) => {
      const key = classifyResendKey(raw);
      if (!key.ok) throw new SetupError(key.message);
      await useSender(key.value);
    }),
  });

  try {
    log(
      `หน้าเชื่อมบัญชี: ${page.url}\n(วางโทเค็นในหน้านี้เท่านั้น ไม่ต้องวางในแชต ใช้ได้ 60 นาที)`,
    );
    if (!options['no-open']) deps.openBrowser(page.url);
    await page.connected;

    if (mail) {
      page.task('mail', 'doing');
      log(`· รอ Resend ยืนยันโดเมน ${sender} (ปกติไม่กี่นาที ไม่ต้องทำอะไร)`);
      if (!(await resendDomainVerified(mail.resend, mail.id, { wait, now, limit: MAIL_WAIT_MS })))
        throw new SetupError(
          `Resend ยังยืนยันโดเมน ${sender} ไม่เสร็จ รอสักพักแล้วรันคำสั่งเดิม ระบบจะทำต่อจากเดิม`,
          4,
        );
      await useSender(await newSendingKey(mail.resend, `${config.name} shop`, mail.id));
      await mail.resend.close();
      mail = null;
    }
    page.task('mail', 'done');

    const owner = await putOnline(context, deps, page.task, {
      ownerEmail,
      slowAddress: true,
      async beforeDeploy() {
        if (dns) await domainIsFree(context, dns);
        deps.project.writeConfig(writeDomainRoute(deps.project.readConfig(), hostname));
      },
    });
    await page.finish({ email: ownerEmail, owner });
    log(
      [
        `เสร็จแล้ว: ${context.address}`,
        ...(owner === 'pending'
          ? [`ให้เจ้าของร้านเปิดอีเมลที่ ${ownerEmail} กดลิงก์ แล้วตั้งรหัสผ่านเอง`]
          : []),
        ...(context.secretNames.has('STRIPE_SECRET_KEY')
          ? []
          : [`ยังรับเงินจริงไม่ได้จนกว่าจะเชื่อม Stripe: ${PRODUCTION.stripe}`]),
      ].join('\n'),
    );
  } catch (error) {
    await page.fail(error instanceof SetupError ? error.message : 'มีบางอย่างไม่สำเร็จ');
    throw error;
  } finally {
    await mail?.resend.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runProduction(process.argv.slice(2));
    process.exit(0);
  } catch (error) {
    console.error(
      error instanceof SetupError ? error.message : `เปิดร้านจริงไม่สำเร็จ: ${error.message}`,
    );
    process.exit(error.exit ?? 1);
  }
}
