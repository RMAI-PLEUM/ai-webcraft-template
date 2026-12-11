#!/usr/bin/env node
/**
 * `pnpm stripe:connect`: connect this LOCAL shop to Stripe in test mode, so the buy button opens
 * a real Stripe Checkout page (test cards only, no real money).
 *
 * It opens a small page on this computer (http://127.0.0.1, a random port and a one-time link)
 * with one hidden box: the owner pastes their Stripe test Secret key there. The script then
 *   1. checks the key with Stripe,
 *   2. asks the Stripe CLI for this computer's webhook signing secret (`stripe listen
 *      --print-secret`, given the key through the environment, never on a command line), and
 *   3. writes STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET into apps/worker/.dev.vars (git ignores
 *      it), leaving every other line alone.
 * No key is printed, logged or sent anywhere but Stripe. Live keys are refused: they belong to the
 * deployed shop (`wrangler secret put`, see README).
 *
 *   pnpm stripe:connect            open the page
 *   pnpm stripe:connect --status   say whether this shop is connected (prints no key)
 *   pnpm stripe:connect --no-open  print the page address instead of opening a browser
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SECRET_KEY,
  STRIPE_API_KEYS_URL,
  WEBHOOK_SECRET,
  chromeCandidates,
  classifyKey,
  findStripeCli,
  isWebhookSecret,
  stripeTestReady,
  upsertDevVars,
} from './lib.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const devVarsPath = join(root, 'apps', 'worker', '.dev.vars');
const args = new Set(process.argv.slice(2));
const PAGE_LIFETIME_MS = 20 * 60 * 1000;

function shopName() {
  try {
    const config = JSON.parse(readFileSync(join(root, 'shop.config.json'), 'utf8'));
    return typeof config.shopName === 'string' ? config.shopName : 'ร้านของคุณ';
  } catch {
    return 'ร้านของคุณ';
  }
}

function readDevVars() {
  return existsSync(devVarsPath) ? readFileSync(devVarsPath, 'utf8') : null;
}

if (readDevVars() === null) {
  console.error(
    'ยังไม่มีไฟล์ apps/worker/.dev.vars ของร้านนี้ ให้ตั้งค่าร้านในเครื่องให้เสร็จก่อน (ดู README หัวข้อรันในเครื่อง) แล้วค่อยเชื่อม Stripe',
  );
  process.exit(1);
}

if (args.has('--status')) {
  const ready = stripeTestReady(readDevVars() ?? '');
  console.log(
    ready
      ? 'Stripe: เชื่อมโหมดทดสอบแล้ว ปุ่มซื้อจะเปิดหน้าชำระเงินของ Stripe (บัตรทดสอบเท่านั้น)'
      : 'Stripe: ยังไม่ได้เชื่อม ปุ่มซื้อจะเปิดหน้าชำระเงินจำลองในร้าน (เชื่อมด้วย pnpm stripe:connect)',
  );
  process.exit(ready ? 0 : 3);
}

const stripeCli = findStripeCli();
if (!stripeCli) {
  const install =
    process.platform === 'win32'
      ? 'winget install --id Stripe.StripeCli -e'
      : process.platform === 'darwin'
        ? 'brew install stripe/stripe-cli/stripe'
        : 'ดูวิธีติดตั้งที่ https://docs.stripe.com/stripe-cli';
  console.error(
    `ยังไม่มี Stripe CLI ในเครื่องนี้ ติดตั้งก่อนด้วย: ${install}\nแล้วเปิดหน้าต่างคำสั่งใหม่ จากนั้นรัน pnpm stripe:connect อีกครั้ง`,
  );
  process.exit(2);
}

/** Check the key with Stripe: a read of Checkout Sessions, which the shop needs anyway. */
async function verifyWithStripe(key) {
  let response;
  try {
    response = await fetch('https://api.stripe.com/v1/checkout/sessions?limit=1', {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return 'ต่อ Stripe ไม่ได้ ตรวจว่าเครื่องต่ออินเทอร์เน็ตอยู่ แล้วลองอีกครั้ง';
  }
  if (response.ok) return null;
  if (response.status === 401) {
    return 'Stripe ไม่รู้จักคีย์นี้ ก๊อป Secret key ใหม่จากหน้า API keys (โหมดทดสอบ) ให้ครบทั้งบรรทัด';
  }
  if (response.status === 403) {
    return 'คีย์นี้ไม่มีสิทธิ์สร้างหน้าชำระเงิน ให้ใช้ Secret key (sk_test_) แทนคีย์แบบจำกัดสิทธิ์';
  }
  return `Stripe ตอบกลับผิดปกติ (${response.status}) ลองใหม่อีกครั้งในอีกสักครู่`;
}

/** This computer's signing secret for `stripe listen`, for the account the key belongs to. */
function webhookSecretFor(key) {
  const result = spawnSync(stripeCli, ['listen', '--print-secret'], {
    encoding: 'utf8',
    env: { ...process.env, STRIPE_API_KEY: key },
    timeout: 60_000,
    windowsHide: true,
  });
  const secret = (result.stdout ?? '').trim();
  return result.status === 0 && isWebhookSecret(secret) ? secret : null;
}

function saveKeys(key, webhookSecret) {
  const current = readDevVars() ?? '';
  const next = upsertDevVars(current, { [SECRET_KEY]: key, [WEBHOOK_SECRET]: webhookSecret });
  const temporary = `${devVarsPath}.${process.pid}.tmp`;
  writeFileSync(temporary, next, { encoding: 'utf8', mode: 0o600 });
  renameSync(temporary, devVarsPath);
}

const token = randomBytes(24).toString('hex');
const name = shopName();
let busy = false;
let done = false;

function escapeHtml(value) {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
}

function page() {
  return `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>เชื่อม Stripe · ${escapeHtml(name)}</title>
<style>
  :root { color-scheme: light; font-family: system-ui, "Noto Sans Thai", sans-serif; }
  body { margin: 0; background: #f4f4f6; color: #1a1a1f; }
  main { max-width: 560px; margin: 48px auto; padding: 32px; background: #fff; border-radius: 20px;
    box-shadow: 0 10px 40px rgb(0 0 0 / 8%); }
  .tag { display: inline-block; padding: 4px 12px; border-radius: 999px; background: #fff4d6;
    color: #7a5200; font-size: 13px; font-weight: 700; }
  h1 { margin: 14px 0 6px; font-size: 26px; }
  p, li { line-height: 1.7; color: #45454f; }
  ol { padding-left: 22px; }
  a { color: #635bff; font-weight: 700; }
  label { display: block; margin-top: 22px; font-weight: 700; }
  input { box-sizing: border-box; width: 100%; margin-top: 8px; padding: 14px 16px; border: 1px solid #d0d0d8;
    border-radius: 12px; font: inherit; font-family: ui-monospace, monospace; }
  input:focus { outline: 2px solid #635bff; border-color: transparent; }
  button { width: 100%; min-height: 52px; margin-top: 16px; border: 0; border-radius: 14px; background: #635bff;
    color: #fff; font: inherit; font-weight: 700; cursor: pointer; }
  button:disabled { opacity: .6; cursor: progress; }
  button.ghost { background: #fff; color: #635bff; border: 1px solid #c9c6ff; }
  #paste { margin-top: 8px; font-size: 18px; }
  #note { min-height: 1.7em; margin-top: 14px; font-weight: 600; }
  #note.error { color: #b42318; }
  #note.ok { color: #067647; }
  small { display: block; margin-top: 18px; color: #6b6b75; line-height: 1.6; }
</style>
</head>
<body>
<main>
  <span class="tag">โหมดทดสอบ · ไม่มีเงินจริง</span>
  <h1>เชื่อม Stripe ให้ ${escapeHtml(name)}</h1>
  <p>ทำครั้งเดียว แล้วปุ่มซื้อคอร์สในร้านจะพาไปหน้าชำระเงินของ Stripe จ่ายด้วยบัตรทดสอบได้ทันที</p>
  <ol>
    <li>หน้า API keys ของ Stripe (โหมดทดสอบ) เปิดให้แล้วในอีกแท็บ ถ้าไม่เห็น <a href="${STRIPE_API_KEYS_URL}" target="_blank" rel="noopener noreferrer">กดเปิดตรงนี้</a> (ถ้า Stripe ให้ล็อกอินก่อน ล็อกอินแล้วยังไม่เห็นหน้า API keys ให้กดลิงก์นี้อีกครั้ง)</li>
    <li>ที่แถว <b>Secret key</b> กดปุ่มก๊อป (คีย์ขึ้นต้นด้วย <code>sk_test_</code>)</li>
    <li>กลับมาที่หน้านี้ แล้วกดปุ่ม <b>วางคีย์แล้วเชื่อม</b> (ถ้าเบราว์เซอร์ถามเรื่องคลิปบอร์ด ให้กดอนุญาต)</li>
  </ol>
  <button id="paste" type="button">วางคีย์แล้วเชื่อม</button>
  <form id="form" autocomplete="off">
    <label for="key">หรือวางเองในช่องนี้ (Ctrl+V หรือ ⌘V แล้วระบบจะเชื่อมให้เอง)</label>
    <input id="key" name="key" type="password" spellcheck="false" autocomplete="off" placeholder="sk_test_…" required>
    <button id="go" type="submit" class="ghost">เชื่อม Stripe</button>
    <p id="note" role="status" aria-live="polite"></p>
  </form>
  <small>คีย์จะถูกเก็บในไฟล์ของร้านในเครื่องนี้เท่านั้น (apps/worker/.dev.vars) ไม่แสดงบนจอ ไม่ส่งเข้าแชต และไม่ขึ้น GitHub คีย์รับเงินจริง (sk_live_) ใช้ตอนเอาร้านขึ้นเว็บจริง ไม่ต้องวางที่นี่</small>
</main>
<script>
  const form = document.getElementById('form');
  const note = document.getElementById('note');
  const go = document.getElementById('go');
  const paste = document.getElementById('paste');
  let busy = false;
  paste.addEventListener('click', async () => {
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch {
      note.className = 'error';
      note.textContent = 'เบราว์เซอร์ไม่ให้อ่านคลิปบอร์ด คลิกช่องข้างล่างแล้วกด Ctrl+V (Mac: ⌘V) แทน';
      form.key.focus();
      return;
    }
    if (!text.trim()) {
      note.className = 'error';
      note.textContent = 'ยังไม่ได้ก๊อปคีย์ กดปุ่มก๊อปที่แถว Secret key ในหน้า Stripe ก่อน';
      return;
    }
    form.key.value = text.trim();
    connect();
  });
  form.key.addEventListener('paste', () => setTimeout(() => { if (form.key.value.trim()) connect(); }, 0));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    connect();
  });
  async function connect() {
    if (busy) return;
    busy = true;
    go.disabled = true;
    paste.disabled = true;
    note.className = '';
    note.textContent = 'กำลังตรวจคีย์กับ Stripe…';
    try {
      const response = await fetch(location.pathname + '/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: form.key.value }),
      });
      const result = await response.json();
      if (result.ok) {
        form.key.value = '';
        form.key.disabled = true;
        paste.hidden = true;
        go.hidden = true;
        try { await navigator.clipboard.writeText(''); } catch {}
        note.className = 'ok';
        note.textContent = 'เชื่อม Stripe โหมดทดสอบแล้ว ✓ ปิดหน้านี้แล้วกลับไปที่ Claude ได้เลย';
        return;
      }
      note.className = 'error';
      note.textContent = result.message || 'เชื่อมไม่สำเร็จ ลองอีกครั้ง';
    } catch {
      note.className = 'error';
      note.textContent = 'หน้านี้หมดอายุแล้ว ให้ Claude เปิดหน้าเชื่อม Stripe ใหม่';
    }
    busy = false;
    go.disabled = false;
    paste.disabled = false;
  }
</script>
</body>
</html>`;
}

function send(response, status, type, body) {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

function json(response, status, value) {
  send(response, status, 'application/json; charset=utf-8', JSON.stringify(value));
}

async function readBody(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 4096) throw new Error('TOO_LARGE');
  }
  return body;
}

const server = createServer(async (request, response) => {
  const origin = `http://127.0.0.1:${server.address().port}`;
  // Only this page, opened from this computer, may talk to this server.
  if (request.headers.host !== origin.slice('http://'.length))
    return send(response, 421, 'text/plain', '');
  const path = new URL(request.url ?? '/', origin).pathname;
  if (request.method === 'GET' && path === `/${token}`) {
    return send(response, 200, 'text/html; charset=utf-8', page());
  }
  if (request.method !== 'POST' || path !== `/${token}/connect`) {
    return send(response, 404, 'text/plain', '');
  }
  if (request.headers.origin !== origin) return send(response, 403, 'text/plain', '');
  if (done) return json(response, 200, { ok: true });
  if (busy) return json(response, 409, { ok: false, message: 'กำลังตรวจคีย์อยู่ รอสักครู่' });
  busy = true;
  try {
    let key;
    try {
      key = JSON.parse(await readBody(request)).key;
    } catch {
      return json(response, 400, { ok: false, message: 'อ่านคีย์ไม่ได้ ลองวางใหม่อีกครั้ง' });
    }
    const checked = classifyKey(key);
    if (!checked.ok) return json(response, 200, { ok: false, message: checked.message });
    const problem = await verifyWithStripe(checked.key);
    if (problem) return json(response, 200, { ok: false, message: problem });
    const webhookSecret = webhookSecretFor(checked.key);
    if (!webhookSecret) {
      return json(response, 200, {
        ok: false,
        message: 'ขอรหัส webhook จาก Stripe CLI ไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง',
      });
    }
    saveKeys(checked.key, webhookSecret);
    done = true;
    json(response, 200, { ok: true });
    console.log(
      '✓ เชื่อม Stripe โหมดทดสอบแล้ว (บันทึกใน apps/worker/.dev.vars โดยไม่แสดงค่า)\n' +
        '  ถ้า pnpm dev เปิดอยู่ ให้ปิดแล้วเปิดใหม่ ร้านจะส่งคนกดซื้อไปหน้าชำระเงินของ Stripe\n' +
        '  ทดสอบจ่ายด้วยบัตร 4242 4242 4242 4242 วันหมดอายุอะไรก็ได้ในอนาคต CVC 3 ตัวอะไรก็ได้',
    );
    setTimeout(() => process.exit(0), 500);
  } finally {
    busy = false;
  }
});

server.listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}/${token}`;
  console.log(
    `เปิดหน้าเชื่อม Stripe แล้ว: ${url}\n` +
      `หน้าก๊อปคีย์ของ Stripe: ${STRIPE_API_KEYS_URL}\n` +
      '(ใช้ได้ 20 นาที วางคีย์ในหน้าเชื่อม ไม่ต้องวางในแชต)',
  );
  if (!args.has('--no-open')) {
    // The connect page first, then Stripe on top: copy there, come back, press the button.
    openInBrowser(url);
    setTimeout(() => openInBrowser(STRIPE_API_KEYS_URL), 800);
  }
});

function openInBrowser(target) {
  const run = (command, commandArgs) =>
    spawn(command, commandArgs, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  const chrome = chromeCandidates(process.platform, process.env).find((path) => existsSync(path));
  if (process.platform === 'win32') {
    if (chrome) return run(chrome, [target]);
    return run('cmd.exe', ['/c', 'start', '', target]);
  }
  if (process.platform === 'darwin') {
    return chrome ? run('open', ['-a', 'Google Chrome', target]) : run('open', [target]);
  }
  return run('xdg-open', [target]);
}

setTimeout(() => {
  if (done) return;
  console.error('หน้าเชื่อม Stripe หมดเวลาแล้ว (20 นาที) รัน pnpm stripe:connect ใหม่เมื่อพร้อม');
  process.exit(4);
}, PAGE_LIFETIME_MS).unref();
