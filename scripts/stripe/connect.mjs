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
  ownShopName,
  stripeTestReady,
  upsertDevVars,
} from './lib.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const devVarsPath = join(root, 'apps', 'worker', '.dev.vars');
const args = new Set(process.argv.slice(2));
const PAGE_LIFETIME_MS = 20 * 60 * 1000;
// The shop's own font files, served from this computer so the page loads nothing from the internet.
const fontFolder = join(root, 'apps/web/node_modules/@fontsource-variable/noto-sans-thai/files');
const FONTS = {
  thai: join(fontFolder, 'noto-sans-thai-thai-wght-normal.woff2'),
  latin: join(fontFolder, 'noto-sans-thai-latin-wght-normal.woff2'),
};
const COPY_ICON =
  '<svg width="20" height="20" viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/></svg>';

/** The owner's own shop name, or '' until they have given one (never the template's sample name). */
function shopName() {
  try {
    return ownShopName(readFileSync(join(root, 'apps', 'worker', 'wrangler.jsonc'), 'utf8'));
  } catch {
    return '';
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
        ? 'curl -fsSL https://cli.stripe.com/install.sh | sh'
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
  const shop = name ? escapeHtml(name) : '';
  return `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>เชื่อม Stripe · ${shop || 'ร้านของคุณ'}</title>
<style>
  @font-face { font-family: 'Noto Sans Thai Variable'; font-weight: 100 900; font-display: swap;
    src: url('/${token}/font/thai') format('woff2'); unicode-range: U+0E01-0E5B, U+200C-200D, U+25CC; }
  @font-face { font-family: 'Noto Sans Thai Variable'; font-weight: 100 900; font-display: swap;
    src: url('/${token}/font/latin') format('woff2'); unicode-range: U+0000-00FF, U+2000-206F, U+2190-21FF; }
  :root { color-scheme: light dark; --page: light-dark(#f5f5f5, #171717); --card: light-dark(#fff, #242424);
    --ink: light-dark(#171717, #f7f7f7); --muted: light-dark(#595959, #c7c7c7); --line: light-dark(#e8e8e8, #3d3d3d);
    --soft: light-dark(#f5f5f5, #303030); --stripe: light-dark(#635bff, #a5a0ff); --ok: light-dark(#256342, #8fd6ac);
    --ok-soft: light-dark(#e8f4ed, #1f3a2a); --error: light-dark(#b42318, #ffb4a9); --error-soft: light-dark(#fef0ee, #43211d); }
  * { box-sizing: border-box; min-width: 0; }
  [hidden] { display: none !important; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px 16px; background: var(--page);
    color: var(--ink); font: 16px/1.65 'Noto Sans Thai Variable', 'Noto Sans Thai', system-ui, sans-serif; }
  main { width: 100%; max-width: 980px; background: var(--card); border: 1px solid var(--line); border-radius: 34px;
    overflow: hidden; box-shadow: 0 18px 48px rgb(0 0 0 / 6%), 0 3px 10px rgb(0 0 0 / 4%); }
  #connect { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); }
  .act { padding: clamp(24px, 5vw, 48px); }
  .shop { display: flex; align-items: center; gap: 10px; margin: 0 0 20px; font-weight: 700; overflow-wrap: anywhere; }
  .shop i { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 14px;
    background: var(--ink); color: var(--card); font-style: normal; font-size: 18px; font-weight: 800; }
  h1 { margin: 0 0 10px; font-size: clamp(27px, 4vw, 36px); line-height: 1.3; font-weight: 800; text-wrap: balance; }
  p { margin: 0; color: var(--muted); }
  ol { margin: 24px 0; padding: 0; list-style: none; display: grid; gap: 14px; counter-reset: step; }
  li { counter-increment: step; display: grid; grid-template-columns: 30px minmax(0, 1fr); gap: 12px; }
  li::before { content: counter(step); display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%;
    background: var(--soft); font-size: 15px; font-weight: 700; line-height: 1; }
  li b { display: block; font-weight: 700; }
  li span { display: block; color: var(--muted); font-size: 15px; }
  a { color: var(--stripe); font-weight: 700; text-underline-offset: 3px; }
  button { width: 100%; min-height: 56px; padding: 12px 18px; border: 0; border-radius: 18px; background: var(--ink);
    color: var(--card); font: inherit; font-size: 18px; font-weight: 700; cursor: pointer;
    transition: transform 160ms ease, box-shadow 160ms ease; }
  button:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 10px 22px rgb(0 0 0 / 15%); }
  button:disabled { opacity: .55; cursor: progress; }
  :is(button, input, a, summary):focus-visible { outline: 3px solid var(--stripe); outline-offset: 3px; }
  #note:empty { display: none; }
  #note { margin-top: 14px; padding: 12px 16px; border-radius: 16px; background: var(--soft); color: var(--ink);
    font-size: 15px; font-weight: 600; }
  #note.error { background: var(--error-soft); color: var(--error); }
  details { margin-top: 12px; }
  summary { display: flex; align-items: center; min-height: 44px; color: var(--muted); font-size: 15px; cursor: pointer;
    text-decoration: underline; text-underline-offset: 3px; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  form { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
  label { grid-column: 1 / -1; color: var(--muted); font-size: 14px; }
  input { width: 100%; min-height: 48px; padding: 10px 16px; border: 1px solid var(--line); border-radius: 16px;
    background: var(--soft); color: var(--ink); font: inherit; }
  #go { width: auto; min-height: 48px; border-radius: 16px; font-size: 16px; }
  .see { display: flex; flex-direction: column; justify-content: center; gap: 18px; padding: clamp(24px, 4vw, 40px);
    background: #635bff; color: #fff; }
  .see p { color: #fff; font-weight: 600; text-wrap: balance; }
  .see small { color: #e6e4ff; font-size: 13px; line-height: 1.6; }
  .win { border-radius: 20px; overflow: hidden; background: #fff; color: #171717; box-shadow: 0 22px 44px rgb(20 10 90 / 32%); }
  .bar { display: flex; gap: 6px; padding: 12px 16px; background: #eeeef4; }
  .bar i { width: 10px; height: 10px; border-radius: 50%; background: #cdcdd8; }
  .win h2 { margin: 0; padding: 16px 18px 10px; font-size: 18px; }
  .key { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 12px 18px;
    border-top: 1px solid #ececf2; font-size: 14px; line-height: 1.45; }
  .key b { display: block; }
  .key code { color: #595959; font: 13px ui-monospace, Consolas, monospace; }
  .key em { display: grid; place-items: center; width: 40px; height: 40px; border: 1px solid #dcdce6; border-radius: 12px; color: #8a8a96; }
  .key.off { opacity: .45; }
  .key.on { background: #f2f1ff; }
  .key.on em { border: 0; background: #635bff; color: #fff; box-shadow: 0 0 0 6px #d9d6ff; }
  svg { display: block; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  #done { max-width: 620px; margin: 0 auto; padding: clamp(36px, 7vw, 72px) 24px; text-align: center; }
  #done .tick { display: grid; place-items: center; width: 84px; height: 84px; margin: 0 auto 22px; border-radius: 28px;
    background: var(--ok-soft); color: var(--ok); }
  #done .card { display: grid; gap: 2px; margin: 26px 0; padding: 20px; border-radius: 24px; background: var(--soft); }
  #done .card b { font-size: clamp(21px, 5.6vw, 30px); font-variant-numeric: tabular-nums; letter-spacing: .04em; }
  #done .card span { color: var(--muted); font-size: 15px; }
  @media (max-width: 760px) {
    body { place-items: start center; padding: 12px; }
    main { border-radius: 28px; }
    #connect { grid-template-columns: minmax(0, 1fr); }
  }
  @media (prefers-reduced-motion: reduce) { button { transition: none; } button:hover:not(:disabled) { transform: none; } }
</style>
</head>
<body>
<main>
  <div id="connect">
    <section class="act">
      ${shop ? `<p class="shop"><i aria-hidden="true">${escapeHtml([...name][0].toUpperCase())}</i>${shop}</p>` : ''}
      <h1>เชื่อมปุ่มซื้อกับ Stripe</h1>
      <p>โหมดทดสอบ ไม่มีเงินจริง ทำครั้งเดียวแล้วลองซื้อคอร์สได้เลย</p>
      <ol>
        <li><div><b>ไปที่แท็บ Stripe</b><span>เปิดไว้ให้แล้ว ถ้าไม่เห็นหรือเพิ่งล็อกอินเสร็จ <a href="${STRIPE_API_KEYS_URL}" target="_blank" rel="noopener noreferrer">เปิดหน้านี้อีกครั้ง</a></span></div></li>
        <li><div><b>กดก๊อปที่แถว Secret key</b><span>คีย์ขึ้นต้นด้วย sk_test_</span></div></li>
        <li><div><b>กลับมากดปุ่มนี้</b><span>ถ้า Chrome ถามเรื่องคลิปบอร์ด ให้กดอนุญาต</span></div></li>
      </ol>
      <button id="paste" type="button">วางคีย์แล้วเชื่อม</button>
      <p id="note" role="status" aria-live="polite"></p>
      <details id="manual">
        <summary>กดปุ่มแล้วไม่ได้ผล วางคีย์เอง</summary>
        <form id="form" autocomplete="off">
          <label for="key">คลิกช่องนี้ แล้วกด Ctrl+V (Mac: ⌘V)</label>
          <input id="key" name="key" type="password" spellcheck="false" autocomplete="off" placeholder="sk_test_…" required>
          <button id="go" type="submit">เชื่อม</button>
        </form>
      </details>
    </section>
    <aside class="see">
      <p>ในหน้า Stripe มองหาแถวนี้ แล้วกดปุ่มก๊อป</p>
      <div class="win" aria-hidden="true">
        <div class="bar"><i></i><i></i><i></i></div>
        <h2>API keys</h2>
        <div class="key off"><div><b>Publishable key</b><code>pk_test_••••••</code></div><em>${COPY_ICON}</em></div>
        <div class="key on"><div><b>Secret key</b><code>sk_test_••••••</code></div><em>${COPY_ICON}</em></div>
      </div>
      <small>ภาพตัวอย่าง หน้าจริงอาจต่างเล็กน้อย<br>คีย์เก็บอยู่ในเครื่องนี้เท่านั้น ไม่แสดงบนจอ ไม่ส่งเข้าแชต และไม่ขึ้น GitHub ส่วนคีย์รับเงินจริง (sk_live_) ยังไม่ใช้ในหน้านี้</small>
    </aside>
  </div>
  <section id="done" hidden tabindex="-1">
    <div class="tick" aria-hidden="true"><svg width="44" height="44" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
    <h1>${shop ? `${shop} เชื่อม Stripe แล้ว` : 'เชื่อม Stripe แล้ว'}</h1>
    <p>ปิดหน้านี้แล้วกลับไปที่ Claude ได้เลย พอร้านเปิดใหม่ ลองกดซื้อคอร์สด้วยบัตรทดสอบใบนี้</p>
    <div class="card"><b>4242 4242 4242 4242</b><span>วันหมดอายุในอนาคต และ CVC 3 ตัวอะไรก็ได้</span></div>
  </section>
</main>
<script>
  const form = document.getElementById('form');
  const note = document.getElementById('note');
  const go = document.getElementById('go');
  const paste = document.getElementById('paste');
  const manual = document.getElementById('manual');
  let busy = false;
  function say(text, kind) {
    note.className = kind || '';
    note.textContent = text;
  }
  paste.addEventListener('click', async () => {
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch {
      say('เบราว์เซอร์ไม่ให้อ่านคลิปบอร์ด คลิกช่องข้างล่างแล้วกด Ctrl+V (Mac: ⌘V) แทน', 'error');
      manual.open = true;
      form.key.focus();
      return;
    }
    if (!text.trim()) {
      say('ยังไม่ได้ก๊อปคีย์ กดปุ่มก๊อปที่แถว Secret key ในหน้า Stripe ก่อน', 'error');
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
    say('กำลังตรวจคีย์กับ Stripe…');
    try {
      const response = await fetch(location.pathname + '/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: form.key.value }),
      });
      const result = await response.json();
      if (result.ok) {
        form.key.value = '';
        try { await navigator.clipboard.writeText(''); } catch {}
        document.getElementById('connect').hidden = true;
        const done = document.getElementById('done');
        done.hidden = false;
        done.focus();
        return;
      }
      say(result.message || 'เชื่อมไม่สำเร็จ ลองอีกครั้ง', 'error');
    } catch {
      say('หน้านี้หมดอายุแล้ว ให้ Claude เปิดหน้าเชื่อม Stripe ใหม่', 'error');
    }
    form.key.value = '';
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
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'",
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
  const font = Object.keys(FONTS).find((subset) => path === `/${token}/font/${subset}`);
  if (request.method === 'GET' && font && existsSync(FONTS[font])) {
    return send(response, 200, 'font/woff2', readFileSync(FONTS[font]));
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
    return chrome ? run('open', ['-a', chrome, target]) : run('open', [target]);
  }
  return run('xdg-open', [target]);
}

setTimeout(() => {
  if (done) return;
  console.error('หน้าเชื่อม Stripe หมดเวลาแล้ว (20 นาที) รัน pnpm stripe:connect ใหม่เมื่อพร้อม');
  process.exit(4);
}, PAGE_LIFETIME_MS).unref();
