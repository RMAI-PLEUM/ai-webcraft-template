/**
 * The one page `pnpm staging:setup` shows the owner. It lives on this computer only
 * (http://127.0.0.1, a random port and a one-time path), loads nothing from the internet, and
 * walks through: paste one Cloudflare token, press Allow in Resend, watch the site go online.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromeCandidates } from '../stripe/lib.mjs';
import { SetupError } from './cloud.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const fontFolder = join(root, 'apps/web/node_modules/@fontsource-variable/noto-sans-thai/files');
const FONTS = {
  thai: join(fontFolder, 'noto-sans-thai-thai-wght-normal.woff2'),
  latin: join(fontFolder, 'noto-sans-thai-latin-wght-normal.woff2'),
};
const PAGE_LIFETIME_MS = 60 * 60_000;
const CALLBACK = '/resend/callback';

const TASKS = [
  ['tables', 'สร้างตารางในฐานข้อมูล'],
  ['build', 'ประกอบเว็บของร้าน'],
  ['deploy', 'ขึ้นเว็บบน Cloudflare'],
  ['open', 'ลองเปิดเว็บ'],
  ['owner', 'สร้างบัญชีเจ้าของร้านและส่งอีเมล (5–15 นาที)'],
];

function escapeHtml(value) {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
}

/** Chrome first (the owner is signed in to everything there), then the default browser. */
export function openInBrowser(target) {
  const run = (command, args) =>
    spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  const chrome = chromeCandidates(process.platform, process.env).find((path) => existsSync(path));
  if (process.platform === 'win32') {
    if (chrome) return run(chrome, [target]);
    return run('cmd.exe', ['/c', 'start', '', target]);
  }
  if (process.platform === 'darwin')
    return chrome ? run('open', ['-a', 'Google Chrome', target]) : run('open', [target]);
  return run('xdg-open', [target]);
}

function html({ path, shopName, address, tokenUrl }) {
  const shop = escapeHtml(shopName);
  const site = escapeHtml(address);
  const badge = `<p class="shop"><i aria-hidden="true">${escapeHtml([...shopName][0].toUpperCase())}</i>${shop}</p>`;
  return `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>ขึ้นเว็บเดโม · ${shop}</title>
<style>
  @font-face { font-family: 'Noto Sans Thai Variable'; font-weight: 100 900; font-display: swap;
    src: url('${path}/font/thai') format('woff2'); unicode-range: U+0E01-0E5B, U+200C-200D, U+25CC; }
  @font-face { font-family: 'Noto Sans Thai Variable'; font-weight: 100 900; font-display: swap;
    src: url('${path}/font/latin') format('woff2'); unicode-range: U+0000-00FF, U+2000-206F, U+2190-21FF; }
  :root { color-scheme: light dark; --page: light-dark(#f5f5f5, #171717); --card: light-dark(#fff, #242424);
    --ink: light-dark(#171717, #f7f7f7); --muted: light-dark(#595959, #c7c7c7); --line: light-dark(#e8e8e8, #3d3d3d);
    --soft: light-dark(#f5f5f5, #303030); --link: light-dark(#b04300, #ffb27a); --ok: light-dark(#256342, #8fd6ac);
    --ok-soft: light-dark(#e8f4ed, #1f3a2a); --error: light-dark(#b42318, #ffb4a9); --error-soft: light-dark(#fef0ee, #43211d); }
  * { box-sizing: border-box; min-width: 0; }
  [hidden] { display: none !important; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px 16px; background: var(--page);
    color: var(--ink); font: 16px/1.65 'Noto Sans Thai Variable', 'Noto Sans Thai', system-ui, sans-serif; }
  main { width: 100%; max-width: 980px; background: var(--card); border: 1px solid var(--line); border-radius: 34px;
    overflow: hidden; box-shadow: 0 18px 48px rgb(0 0 0 / 6%), 0 3px 10px rgb(0 0 0 / 4%); }
  .view { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); }
  .view.one { grid-template-columns: minmax(0, 1fr); }
  .act { padding: clamp(24px, 5vw, 48px); }
  .one .act { width: 100%; max-width: 680px; margin: 0 auto; }
  p { margin: 0; color: var(--muted); }
  .shop { display: flex; align-items: center; gap: 10px; margin: 0 0 20px; font-weight: 700; overflow-wrap: anywhere; color: var(--ink); }
  .shop i { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 14px;
    background: var(--ink); color: var(--card); font-style: normal; font-size: 18px; font-weight: 800; }
  .count { margin: 0 0 4px; font-size: 15px; font-weight: 600; }
  h1 { margin: 0 0 10px; font-size: clamp(27px, 4vw, 36px); line-height: 1.3; font-weight: 800; text-wrap: balance; outline: 0; }
  ol, ul { margin: 24px 0; padding: 0; list-style: none; display: grid; gap: 14px; }
  ol { counter-reset: step; }
  ol li { counter-increment: step; display: grid; grid-template-columns: 30px minmax(0, 1fr); gap: 12px; }
  ol li::before { content: counter(step); display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%;
    background: var(--soft); font-size: 15px; font-weight: 700; line-height: 1; }
  li b { display: block; font-weight: 700; }
  li span { display: block; color: var(--muted); font-size: 15px; }
  a { color: var(--link); font-weight: 700; text-underline-offset: 3px; overflow-wrap: anywhere; }
  .button, button { display: grid; place-items: center; width: 100%; min-height: 56px; padding: 12px 18px; border: 1px solid transparent;
    border-radius: 18px; background: var(--ink); color: var(--card); font: inherit; font-size: 18px; font-weight: 700; text-align: center;
    text-decoration: none; cursor: pointer; transition: transform 160ms ease, box-shadow 160ms ease; }
  .quiet { background: var(--soft); color: var(--ink); border-color: var(--line); }
  .pair { display: grid; gap: 10px; }
  :is(.button, button):hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 10px 22px rgb(0 0 0 / 15%); }
  button:disabled { opacity: .55; cursor: progress; }
  :is(button, input, a, summary):focus-visible { outline: 3px solid var(--link); outline-offset: 3px; }
  .note { margin-top: 14px; padding: 12px 16px; border-radius: 16px; background: var(--soft); color: var(--ink); font-size: 15px; font-weight: 600; }
  .note:empty { display: none; }
  .note.error { background: var(--error-soft); color: var(--error); }
  details { margin-top: 12px; }
  summary { display: flex; align-items: center; min-height: 44px; color: var(--muted); font-size: 15px; cursor: pointer;
    text-decoration: underline; text-underline-offset: 3px; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  form { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
  label { grid-column: 1 / -1; color: var(--muted); font-size: 14px; }
  input { width: 100%; min-height: 48px; padding: 10px 16px; border: 1px solid var(--line); border-radius: 16px;
    background: var(--soft); color: var(--ink); font: inherit; }
  form button { width: auto; min-height: 48px; border-radius: 16px; font-size: 16px; }
  .see { display: flex; flex-direction: column; justify-content: center; gap: 18px; padding: clamp(24px, 4vw, 40px); background: #a83f00; color: #fff; }
  .see.resend { background: light-dark(#171717, #101010); }
  .see p { color: #fff; font-weight: 600; text-wrap: balance; }
  .see small { color: #f3e9e2; font-size: 13px; line-height: 1.6; }
  .win { border-radius: 20px; overflow: hidden; background: #fff; color: #171717; box-shadow: 0 22px 44px rgb(0 0 0 / 28%); }
  .bar { display: flex; gap: 6px; padding: 12px 16px; background: #eee; }
  .bar i { width: 10px; height: 10px; border-radius: 50%; background: #cdcdcd; }
  .row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 14px 18px; font-size: 14px; line-height: 1.45; }
  .row + .row { border-top: 1px solid #ececec; }
  .row b { display: block; overflow-wrap: anywhere; }
  .row code { color: #595959; font: 13px ui-monospace, Consolas, monospace; }
  .row em { padding: 8px 14px; border-radius: 10px; background: #a83f00; color: #fff; box-shadow: 0 0 0 5px #ffd9bf; font-style: normal; font-weight: 700; }
  .resend .row em { background: #171717; box-shadow: 0 0 0 5px #d9d9d9; }
  #tasks li { display: grid; grid-template-columns: 30px minmax(0, 1fr); gap: 12px; align-items: center; }
  #tasks span { font-size: 16px; font-weight: 600; }
  #tasks i { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; background: var(--soft); font-style: normal; font-size: 15px; }
  #tasks .doing span { color: var(--ink); }
  #tasks .doing i { background: none; border: 3px solid var(--line); border-top-color: var(--ink); animation: turn 900ms linear infinite; }
  #tasks .done i { background: var(--ok-soft); color: var(--ok); }
  #tasks .failed i { background: var(--error-soft); color: var(--error); }
  @keyframes turn { to { transform: rotate(360deg); } }
  .tick { display: grid; place-items: center; width: 84px; height: 84px; margin: 0 0 22px; border-radius: 28px; background: var(--ok-soft); color: var(--ok); }
  .tick svg { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .card { display: grid; gap: 2px; margin: 22px 0; padding: 20px; border-radius: 24px; background: var(--soft); }
  .card span { color: var(--muted); font-size: 15px; overflow-wrap: anywhere; }
  .last { margin-top: 22px; }
  @media (max-width: 760px) {
    body { place-items: start center; padding: 12px; }
    main { border-radius: 28px; }
    .view { grid-template-columns: minmax(0, 1fr); }
  }
  @media (prefers-reduced-motion: reduce) {
    .button, button { transition: none; }
    :is(.button, button):hover:not(:disabled) { transform: none; }
    #tasks .doing i { animation: none; }
  }
</style>
</head>
<body>
<main>
  <div class="view" data-view="r2" hidden>
    <section class="act">
      ${badge}
      <p class="count"></p>
      <h1 tabindex="-1">ให้ร้านเก็บคลิปได้</h1>
      <p>ก๊อปโทเค็นจาก Cloudflare มาวาง ครั้งเดียวจบ</p>
      <ol>
        <li><div><b>เปิดหน้า Cloudflare</b><span>เลือกค่าไว้ให้ครบแล้ว ไม่ต้องแก้อะไร</span></div></li>
        <li><div><b>กด Continue to summary แล้วกด Create Token</b><span>ปุ่มอยู่ล่างสุดของหน้า</span></div></li>
        <li><div><b>กด Copy แล้วกลับมาหน้านี้</b><span>ถ้า Chrome ถามเรื่องคลิปบอร์ด ให้กดอนุญาต</span></div></li>
      </ol>
      <div class="pair">
        <a class="button" id="open-token" href="${escapeHtml(tokenUrl)}" target="_blank" rel="noopener noreferrer">เปิดหน้า Cloudflare</a>
        <button class="quiet" id="paste" type="button">วางโทเค็นแล้วเชื่อม</button>
      </div>
      <p class="note" role="status" aria-live="polite"></p>
      <details>
        <summary>กดปุ่มแล้วไม่ได้ผล วางโทเค็นเอง</summary>
        <form data-send="r2" autocomplete="off">
          <label for="token">คลิกช่องนี้ แล้วกด Ctrl+V (Mac: ⌘V)</label>
          <input id="token" name="pasted" type="password" spellcheck="false" autocomplete="off" required>
          <button type="submit">เชื่อม</button>
        </form>
      </details>
    </section>
    <aside class="see">
      <p>หลังกด Create Token จะเห็นแบบนี้ กด Copy</p>
      <div class="win" aria-hidden="true">
        <div class="bar"><i></i><i></i><i></i></div>
        <div class="row"><div><b>API token</b><code>••••••••••••••••</code></div><em>Copy</em></div>
      </div>
      <small>ภาพตัวอย่าง หน้าจริงอาจต่างเล็กน้อย<br>โทเค็นนี้ใช้กับที่เก็บไฟล์ (R2) ในบัญชีของคุณเท่านั้น ส่งเข้าที่เก็บรหัสลับของ Cloudflare โดยตรง ไม่แสดงบนจอ ไม่เข้าแชต และไม่ขึ้น GitHub</small>
    </aside>
  </div>

  <div class="view" data-view="resend" hidden>
    <section class="act">
      ${badge}
      <p class="count"></p>
      <h1 tabindex="-1">ให้ร้านส่งอีเมลได้</h1>
      <p>กดอนุญาตใน Resend ไม่ต้องก๊อปคีย์</p>
      <ol>
        <li><div><b>กดปุ่มข้างล่าง</b><span>ล็อกอิน Resend ก่อนถ้าถูกถาม</span></div></li>
        <li><div><b>กดอนุญาต (Allow)</b><span>แล้วจะกลับมาหน้านี้เอง</span></div></li>
      </ol>
      <a class="button" id="allow" href="${path}/resend">เชื่อม Resend</a>
      <p class="note" role="status" aria-live="polite"></p>
      <details>
        <summary>กดแล้วไม่ได้ผล วางคีย์เอง</summary>
        <form data-send="resend-key" autocomplete="off">
          <label for="key">สร้างคีย์แบบ Sending access ที่ <a href="https://resend.com/api-keys" target="_blank" rel="noopener noreferrer">หน้า API Keys ของ Resend</a> แล้ววางที่นี่</label>
          <input id="key" name="pasted" type="password" spellcheck="false" autocomplete="off" placeholder="re_…" required>
          <button type="submit">เชื่อม</button>
        </form>
      </details>
    </section>
    <aside class="see resend">
      <p>ในหน้า Resend กดปุ่มอนุญาต</p>
      <div class="win" aria-hidden="true">
        <div class="bar"><i></i><i></i><i></i></div>
        <div class="row"><div><b>${shop}</b>ขอสิทธิ์ใช้บัญชี Resend</div></div>
        <div class="row"><div></div><em>Allow</em></div>
      </div>
      <small>ภาพตัวอย่าง หน้าจริงอาจต่างเล็กน้อย<br>สิทธิ์นี้ใช้ไม่กี่วินาทีเพื่อสร้างคีย์ที่ส่งอีเมลได้อย่างเดียว แล้วระบบคืนสิทธิ์ให้เอง</small>
    </aside>
  </div>

  <div class="view one" data-view="work" hidden>
    <section class="act">
      ${badge}
      <h1 tabindex="-1">กำลังขึ้นเว็บให้</h1>
      <p>ไม่ต้องกดอะไรแล้ว เปิดหน้านี้ไว้ หรือกลับไปรอที่ Claude</p>
      <ul id="tasks">${TASKS.map(([id, label]) => `<li data-task="${id}"><i aria-hidden="true"></i><span>${label}</span></li>`).join('')}</ul>
      <p class="note" role="status" aria-live="polite"></p>
    </section>
  </div>

  <div class="view one" data-view="done" hidden>
    <section class="act">
      <div class="tick" aria-hidden="true"><svg width="44" height="44" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
      <h1 tabindex="-1">${shop} ขึ้นเว็บแล้ว</h1>
      <p><a href="${site}" target="_blank" rel="noopener noreferrer">${site}</a></p>
      <div class="card" id="inbox"><b>เหลืออย่างเดียว: ตั้งรหัสผ่านเจ้าของร้าน</b><span>เปิดอีเมลที่ <strong id="email"></strong> กดลิงก์ในนั้น แล้วตั้งรหัสผ่านเอง ไม่เจอให้ดูใน Spam</span></div>
      <p class="last">ปิดหน้านี้แล้วกลับไปที่ Claude ได้เลย</p>
    </section>
  </div>
</main>
<script>
  const base = ${JSON.stringify(path)};
  const views = [...document.querySelectorAll('[data-view]')];
  let shown = '';
  let busy = false;
  let lost = 0;
  const current = () => views.find((view) => view.dataset.view === shown);
  function say(text, kind) {
    const note = current() && current().querySelector('.note');
    if (!note) return;
    note.className = 'note ' + (kind || '');
    note.textContent = text;
  }
  function show(state) {
    if (state.view !== shown) {
      const first = !shown;
      shown = state.view;
      views.forEach((view) => { view.hidden = view.dataset.view !== shown; });
      if (!first) current().querySelector('h1').focus();
    }
    const count = current().querySelector('.count');
    if (count) count.textContent = state.count;
    for (const item of document.querySelectorAll('[data-task]')) {
      const status = state.tasks[item.dataset.task] || '';
      item.className = status;
      item.querySelector('i').textContent = status === 'done' ? '✓' : status === 'failed' ? '!' : '';
    }
    document.getElementById('email').textContent = state.email;
    document.getElementById('inbox').hidden = !state.email;
    if (state.message && !busy) say(state.message, 'error');
  }
  async function poll() {
    try {
      const state = await (await fetch(base + '/state')).json();
      lost = 0;
      show(state);
      if (state.ended) return;
    } catch {
      lost += 1;
      if (lost > 4) return say('หน้านี้หมดอายุแล้ว ให้ Claude เปิดให้ใหม่', 'error');
    }
    setTimeout(poll, 1500);
  }
  async function send(form) {
    if (busy) return;
    busy = true;
    const controls = current().querySelectorAll('button');
    controls.forEach((button) => { button.disabled = true; });
    say('กำลังตรวจและเชื่อม ใช้เวลาไม่เกินครึ่งนาที…');
    try {
      const response = await fetch(base + '/' + form.dataset.send, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: form.elements.pasted.value }),
      });
      const result = await response.json();
      if (result.ok) {
        try { await navigator.clipboard.writeText(''); } catch {}
        say('');
        show(result.state);
      } else say(result.message || 'เชื่อมไม่สำเร็จ ลองอีกครั้ง', 'error');
    } catch {
      say('หน้านี้หมดอายุแล้ว ให้ Claude เปิดให้ใหม่', 'error');
    }
    form.elements.pasted.value = '';
    busy = false;
    controls.forEach((button) => { button.disabled = false; });
  }
  for (const form of document.forms) {
    const box = form.elements.pasted;
    box.addEventListener('paste', () => setTimeout(() => { if (box.value.trim()) send(form); }, 0));
    form.addEventListener('submit', (event) => { event.preventDefault(); send(form); });
  }
  // Once the token page is open, pasting is the next thing to press.
  const opener = document.getElementById('open-token');
  const paste = document.getElementById('paste');
  opener.addEventListener('click', () => { opener.classList.add('quiet'); paste.classList.remove('quiet'); });
  paste.addEventListener('click', async () => {
    const form = document.forms[0];
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch {
      say('เบราว์เซอร์ไม่ให้อ่านคลิปบอร์ด คลิกช่องข้างล่างแล้วกด Ctrl+V (Mac: ⌘V) แทน', 'error');
      form.closest('details').open = true;
      form.elements.pasted.focus();
      return;
    }
    if (!text.trim()) return say('ยังไม่ได้ก๊อปโทเค็น กด Copy ในหน้า Cloudflare ก่อน', 'error');
    form.elements.pasted.value = text.trim();
    send(form);
  });
  document.getElementById('allow').addEventListener('click', () => say('กำลังเปิดหน้า Resend…'));
  poll();
</script>
</body>
</html>`;
}

async function readValue(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 4096) throw new SetupError('ข้อความที่วางยาวเกินไป');
  }
  try {
    return JSON.parse(body).value;
  } catch {
    throw new SetupError('อ่านค่าที่วางไม่ได้ ลองวางใหม่อีกครั้ง');
  }
}

/**
 * Serve the page and wait for the owner. `connected` resolves once everything in `need` is done.
 */
export async function servePage({
  shopName,
  address,
  tokenUrl,
  need,
  onCloudflareToken,
  onResendKey,
  startResend,
  finishResend,
  lifetime = PAGE_LIFETIME_MS,
}) {
  const path = `/${randomBytes(24).toString('hex')}`;
  const steps = ['r2', 'resend'].filter((step) => need[step]);
  const total = steps.length;
  const state = { view: steps[0] ?? 'work', tasks: {}, message: '', email: '', ended: false };
  let signIn = null;
  let busy = false;
  let seenEnd = () => {};
  let resolveConnected;
  let rejectConnected;
  const connected = new Promise((done, failed) => {
    resolveConnected = done;
    rejectConnected = failed;
  });
  connected.catch(() => {});

  const publicState = () => ({
    ...state,
    count: total > 1 ? `ขั้นที่ ${total - steps.length + 1} จาก ${total}` : '',
  });

  /** Run one connection at a time and turn problems into a sentence for the page. */
  async function connect(step, action) {
    if (steps[0] !== step) return { ok: true };
    if (busy) return { ok: false, message: 'กำลังเชื่อมอยู่ รอสักครู่' };
    busy = true;
    state.message = '';
    try {
      await action();
      steps.shift();
      state.view = steps[0] ?? 'work';
      if (!steps.length) resolveConnected();
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof SetupError ? error.message : 'เชื่อมไม่สำเร็จ ลองอีกครั้ง',
      };
    } finally {
      busy = false;
    }
  }

  const server = createServer(async (request, response) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const send = (status, type, body, headers = {}) => {
      response.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        ...headers,
      });
      response.end(body);
    };
    const json = (value) => send(200, 'application/json; charset=utf-8', JSON.stringify(value));
    const goTo = (location) => send(303, 'text/plain', '', { Location: location });

    // Only this page, opened from this computer, may talk to this server.
    if (request.headers.host !== origin.slice('http://'.length)) return send(421, 'text/plain', '');
    const url = new URL(request.url ?? '/', origin);

    if (request.method === 'GET') {
      if (url.pathname === path)
        return send(200, 'text/html; charset=utf-8', html({ path, shopName, address, tokenUrl }));
      if (url.pathname === `${path}/state`) {
        if (state.ended) response.on('finish', seenEnd);
        return json(publicState());
      }
      const font = Object.keys(FONTS).find((name) => url.pathname === `${path}/font/${name}`);
      if (font && existsSync(FONTS[font]))
        return send(200, 'font/woff2', readFileSync(FONTS[font]));
      if (url.pathname === `${path}/resend`) {
        state.message = '';
        try {
          signIn = await startResend(`${origin}${CALLBACK}`);
          return goTo(signIn.url);
        } catch (error) {
          state.message = error instanceof SetupError ? error.message : 'เปิดหน้า Resend ไม่ได้';
          return goTo(path);
        }
      }
      // Resend comes back here. Only the sign-in this page started, once, is accepted.
      if (url.pathname === CALLBACK && signIn && url.searchParams.get('state') === signIn.state) {
        const started = signIn;
        const code = url.searchParams.get('code');
        signIn = null;
        const result = code
          ? await connect('resend', () => finishResend(started, code))
          : { ok: false, message: 'ยังไม่ได้กดอนุญาตใน Resend กดเชื่อม Resend แล้วลองอีกครั้ง' };
        if (!result.ok) state.message = result.message;
        return goTo(path);
      }
      return send(404, 'text/plain', '');
    }

    const step = { [`${path}/r2`]: 'r2', [`${path}/resend-key`]: 'resend' }[url.pathname];
    if (request.method !== 'POST' || !step) return send(404, 'text/plain', '');
    if (request.headers.origin !== origin) return send(403, 'text/plain', '');
    const result = await connect(step, async () => {
      const value = await readValue(request);
      await (step === 'r2' ? onCloudflareToken(value) : onResendKey(value));
    });
    json(result.ok ? { ok: true, state: publicState() } : result);
  });

  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  if (!steps.length) resolveConnected();
  const timer = setTimeout(
    () =>
      rejectConnected(
        new SetupError('หน้าเชื่อมบัญชีหมดเวลาแล้ว (60 นาที) รันคำสั่งเดิมอีกครั้ง', 4),
      ),
    lifetime,
  );
  connected.finally(() => clearTimeout(timer)).catch(() => {});

  /** Let an open page pick up the last state, then close. */
  async function end() {
    const seen = new Promise((done) => (seenEnd = done));
    state.ended = true;
    clearTimeout(timer);
    await Promise.race([seen, new Promise((done) => setTimeout(done, 4_000))]);
    server.close();
    server.closeAllConnections();
  }

  return {
    url: `http://127.0.0.1:${server.address().port}${path}`,
    connected,
    task(id, status) {
      state.tasks[id] = status;
    },
    finish({ email, owner }) {
      state.view = 'done';
      state.email = owner === 'pending' ? email : '';
      return end();
    },
    fail(message) {
      for (const id of Object.keys(state.tasks))
        if (state.tasks[id] === 'doing') state.tasks[id] = 'failed';
      state.message = `${message} กลับไปที่ Claude ได้เลย`;
      return end();
    },
  };
}
