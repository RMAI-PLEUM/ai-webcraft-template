#!/usr/bin/env node
/**
 * `pnpm production:stripe`: let the REAL shop take real money. One page on this computer opens
 * Stripe, the owner copies the live secret key and pastes it there; the script creates the live
 * webhook endpoint and stores the key and the endpoint's signing secret as Cloudflare secrets of
 * the real shop. The live key stays in memory only: it is never printed, never written to a file
 * (not even .dev.vars) and never reaches the test site.
 *
 *   pnpm production:stripe                         say what would happen (changes nothing)
 *   pnpm production:stripe --yes https://<domain>  connect (does nothing when it already is)
 *     --again     a new key or a new webhook endpoint
 *     --account   choose between several Cloudflare accounts
 *     --no-open   print the page address instead of opening a browser
 *
 * Exit codes: 0 connected (or plan printed), 1 failed, 2 no shop name, 3 sign in to Cloudflare,
 * 4 ran out of time or this computer can't reach the shop yet, 8 the real shop isn't online yet.
 */
import { pathToFileURL } from 'node:url';

import { SECRET_KEY, WEBHOOK_PATH, WEBHOOK_SECRET } from '../stripe/lib.mjs';
import { SetupError, connectedTo, stripe, wait as realWait } from '../staging/cloud.mjs';
import { PRODUCTION, classifyLiveKey, isPlaceholder, parseArguments } from '../staging/lib.mjs';
import { openInBrowser, servePage } from '../staging/page.mjs';
import { inspect, siteAnswers } from '../staging/setup.mjs';
import { connectSite, endpointsFor, webhookAnswer } from '../staging/stripe.mjs';
import * as project from '../staging/wrangler.mjs';

function liveKeyError({ status }, what) {
  if (status === 401)
    return new SetupError('Stripe ไม่รู้จักคีย์นี้ ก๊อปคีย์ใหม่ทั้งบรรทัดแล้วลองอีกครั้ง');
  if (status === 403)
    return new SetupError(
      'คีย์นี้สิทธิ์ไม่พอให้ร้านรับเงิน สร้างคีย์ใหม่ใน Stripe แบบสิทธิ์เต็ม (Full access) แล้ววางอีกครั้ง',
    );
  return new SetupError(`Stripe ${what}ไม่สำเร็จ (${status})`);
}

/** Everything that can be wrong with a key is found here, while the page can still say so. */
async function checkKey(api, restricted) {
  const account = await api('GET', '/account');
  if (account.status === 401) throw liveKeyError(account, '');
  if (account.ok && account.payload.charges_enabled === false)
    throw new SetupError(
      'Stripe ยังไม่เปิดให้บัญชีนี้รับเงินจริง กรอกข้อมูลธุรกิจและบัญชีธนาคารใน Stripe ให้ครบ รอจนอนุมัติ แล้วลองอีกครั้ง',
    );
  // An order without any content: 400 when the key may create payment pages, 403 when it may not.
  if (restricted && (await api('POST', '/checkout/sessions')).status === 403)
    throw liveKeyError({ status: 403 }, '');
}

/** A reminder only: live mode has its own switch for PromptPay. */
async function promptPayIsOff(api) {
  const listed = await api('GET', '/payment_method_configurations?limit=100');
  const own = (listed.payload?.data ?? []).find((set) => set.is_default && !set.application);
  return own?.promptpay?.display_preference?.value === 'off';
}

export async function runLiveStripe(argv, overrides = {}) {
  const deps = {
    fetch: globalThis.fetch,
    log: console.log,
    openBrowser: openInBrowser,
    project,
    wait: realWait,
    ...overrides,
  };
  const { fetch, log } = deps;
  const options = parseArguments(argv, { flags: ['again', 'no-open'], values: ['yes', 'account'] });
  deps.options = options;

  const context = await inspect(deps, PRODUCTION);
  const { config, secretNames } = context;
  if (isPlaceholder(config.PUBLIC_APP_URL) || !context.workerExists)
    throw new SetupError(`ร้านจริงยังไม่ขึ้น ทำ ${PRODUCTION.setup} ให้เสร็จก่อน`, 8);
  const address = config.PUBLIC_APP_URL.replace(/\/$/, '');
  // Stripe shows a live key only once, so nothing is asked while the shop can't be checked.
  if (!(await siteAnswers(deps, address))) {
    const { hostname } = new URL(address);
    const online =
      hostname.endsWith('.workers.dev') ||
      (await connectedTo(context.api, hostname)) === config.name;
    throw online
      ? new SetupError(
          `เครื่องนี้ยังเปิด ${address} ไม่ได้ จึงยังไม่ขอคีย์ ถ้าเพิ่งผูกโดเมน ให้รอสักพัก (ไม่เกิน 1 ชั่วโมง) แล้วรันคำสั่งเดิม`,
          4,
        )
      : new SetupError(`ร้านจริงยังไม่ขึ้นที่ ${address} ทำ ${PRODUCTION.setup} ให้เสร็จก่อน`, 8);
  }
  const stored = secretNames.has(SECRET_KEY) && secretNames.has(WEBHOOK_SECRET);
  const connected = stored && (await webhookAnswer(context, deps, 5)) === 401;

  if (!options.yes) {
    log(
      [
        `รับเงินจริงที่ ${address}`,
        `${connected ? '✓' : '·'} คีย์รับเงินจริงของ Stripe (เจ้าของร้านก๊อปวาง 1 ครั้ง)`,
        `${connected ? '✓' : '·'} webhook โหมดจริง (สร้างให้เอง)`,
        connected
          ? 'เชื่อมอยู่แล้ว ถ้าเปลี่ยนคีย์ใน Stripe ให้เพิ่ม --again'
          : `หลังจากนี้ลูกค้าจ่ายเงินจริงได้ทันที เริ่มด้วย: ${PRODUCTION.stripe} --yes ${address}`,
      ].join('\n'),
    );
    return;
  }
  if (options.yes.replace(/\/$/, '') !== address)
    throw new SetupError(`ที่อยู่หลัง --yes ไม่ตรงกับร้านจริง (${address}) ยังไม่ได้ทำอะไร`);
  if (connected && !options.again) {
    log(`✓ ร้านจริงเชื่อม Stripe อยู่แล้ว: ${address}`);
    return;
  }

  let key = '';
  let older = [];
  const page = await servePage({
    shopName: config.APP_NAME,
    address,
    place: PRODUCTION,
    need: { stripe: true },
    tasks: ['webhook', 'check'],
    async onStripeKey(raw) {
      const pasted = classifyLiveKey(raw);
      try {
        if (!pasted.ok) throw new SetupError(pasted.message);
        const api = stripe({ fetch, key: pasted.value });
        await checkKey(api, pasted.restricted);
        older = await endpointsFor(api, new URL(WEBHOOK_PATH, address).href, liveKeyError);
        key = pasted.value;
      } catch (error) {
        if (error instanceof SetupError) log(`! ${error.message}`);
        throw error;
      }
    },
  });
  try {
    log(
      `หน้าวางคีย์ Stripe: ${page.url}\n(วางคีย์ในหน้านี้เท่านั้น ไม่ต้องวางในแชต ใช้ได้ 60 นาที)`,
    );
    if (!options['no-open']) deps.openBrowser(page.url);
    await page.connected;

    const api = stripe({ fetch, key });
    page.task('webhook', 'doing');
    await connectSite(context, { api, key, live: true, older, log, stripeError: liveKeyError });
    page.task('webhook', 'done');
    page.task('check', 'doing');
    const status = await webhookAnswer(context, deps);
    if (status !== 401)
      throw new SetupError(
        `ใส่ค่าแล้วแต่ร้านจริงยังไม่รับ webhook (ตอบ ${status || 'ไม่ได้'}) รอ 1 นาทีแล้วรันคำสั่งเดิม`,
      );
    page.task('check', 'done');
    if (await promptPayIsOff(api))
      log(
        '! พร้อมเพย์ยังปิดอยู่ในโหมดจริง เปิดได้ที่ https://dashboard.stripe.com/settings/payment_methods',
      );
    await page.finish({ email: '', owner: '' });
    log(`✓ ร้านจริงรับเงินได้แล้ว: ${address}\nต่อไปจ่ายจริง ฿20 แล้วคืนเงินเต็มจำนวน`);
  } catch (error) {
    await page.fail(error instanceof SetupError ? error.message : 'มีบางอย่างไม่สำเร็จ');
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runLiveStripe(process.argv.slice(2));
    process.exit(0);
  } catch (error) {
    console.error(
      error instanceof SetupError
        ? error.message
        : `เชื่อม Stripe กับร้านจริงไม่สำเร็จ: ${error.message}`,
    );
    process.exit(error.exit ?? 1);
  }
}
