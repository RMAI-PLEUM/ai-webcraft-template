/**
 * Small, side-effect-free helpers shared by `pnpm stripe:connect` and the webhook forwarder that
 * `pnpm dev` runs. Nothing here talks to Stripe or prints a secret; only findStripeCli looks at
 * the computer (it runs `stripe --version`).
 */

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

export const SECRET_KEY = 'STRIPE_SECRET_KEY';
export const WEBHOOK_SECRET = 'STRIPE_WEBHOOK_SECRET';

/** The Stripe events the worker acts on (see apps/worker/src/payments/routes.ts). */
export const WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'charge.refunded',
];

export const WEBHOOK_PATH = '/api/integrations/stripe/webhook';

/**
 * Sort a pasted value into what the local shop may use. Only test-mode secret or restricted keys
 * are accepted here: live keys belong to the deployed shop (`wrangler secret put`), never to a
 * file on this computer.
 *
 * @param {unknown} raw
 * @returns {{ ok: true, key: string } | { ok: false, reason: string, message: string }}
 */
export function classifyKey(raw) {
  const key = typeof raw === 'string' ? raw.trim().replace(/^["']|["']$/g, '') : '';
  if (!key) return { ok: false, reason: 'EMPTY', message: 'ยังไม่ได้วางคีย์' };
  if (/^(sk|rk)_live_/.test(key)) {
    return {
      ok: false,
      reason: 'LIVE_KEY',
      message:
        'คีย์นี้เป็นคีย์รับเงินจริง (live) ใช้ตอนเอาร้านขึ้นเว็บจริงเท่านั้น ในเครื่องให้ใช้คีย์ทดสอบที่ขึ้นต้นด้วย sk_test_',
    };
  }
  if (/^pk_(test|live)_/.test(key)) {
    return {
      ok: false,
      reason: 'PUBLISHABLE_KEY',
      message: 'นี่คือ Publishable key (pk_) ให้ก๊อปช่อง Secret key ที่ขึ้นต้นด้วย sk_test_ แทน',
    };
  }
  if (/^whsec_/.test(key)) {
    return {
      ok: false,
      reason: 'WEBHOOK_SECRET',
      message: 'นี่คือรหัส webhook ไม่ใช่คีย์ ให้ก๊อป Secret key ที่ขึ้นต้นด้วย sk_test_',
    };
  }
  if (!/^(sk|rk)_test_[A-Za-z0-9]{16,}$/.test(key)) {
    return {
      ok: false,
      reason: 'NOT_A_KEY',
      message: 'รูปแบบคีย์ไม่ถูก ให้ก๊อป Secret key ทั้งบรรทัด (ขึ้นต้นด้วย sk_test_)',
    };
  }
  return { ok: true, key };
}

/** True when a value is a webhook signing secret as `stripe listen --print-secret` prints it. */
export function isWebhookSecret(value) {
  return typeof value === 'string' && /^whsec_[A-Za-z0-9]{16,}$/.test(value.trim());
}

/**
 * Read one NAME="value" line from a .dev.vars file. Returns '' when it is missing or empty.
 *
 * @param {string} text
 * @param {string} name
 */
export function readDevVar(text, name) {
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!match || match[1] !== name) continue;
    return match[2]
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .replace(/^'(.*)'$/, '$1');
  }
  return '';
}

/**
 * Set NAME="value" lines in a .dev.vars file: replace the line where the name already is, or add
 * it at the end. Every other line, comment and line ending stays as it was.
 *
 * @param {string} text
 * @param {Record<string, string>} values
 */
export function upsertDevVars(text, values) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.length ? text.split(/\r?\n/) : [];
  const pending = new Map(Object.entries(values));
  const next = lines.map((line) => {
    const match = /^\s*([A-Z0-9_]+)\s*=/.exec(line);
    if (!match || !pending.has(match[1])) return line;
    const value = pending.get(match[1]);
    pending.delete(match[1]);
    return `${match[1]}="${value}"`;
  });
  if (pending.size) {
    while (next.length && next[next.length - 1] === '') next.pop();
    for (const [name, value] of pending) next.push(`${name}="${value}"`);
    next.push('');
  }
  return next.join(eol);
}

/**
 * The shop name the owner chose, from APP_NAME of the test site in apps/worker/wrangler.jsonc.
 * Returns '' while it is still the template's placeholder. shop.config.json is not used: until the
 * owner brands the shop, the name there is the template's sample name.
 *
 * @param {string} wranglerText
 */
export function ownShopName(wranglerText) {
  const match = /"staging"\s*:\s*\{[\s\S]*?"APP_NAME"\s*:\s*("(?:[^"\\\n]|\\.)*")/.exec(
    wranglerText,
  );
  if (!match) return '';
  try {
    const name = JSON.parse(match[1]).trim();
    return name.includes('REPLACE_') ? '' : name;
  } catch {
    return '';
  }
}

/** Both test keys the worker needs before it sends buyers to Stripe (see stripeConfigured). */
export function stripeTestReady(text) {
  return (
    classifyKey(readDevVar(text, SECRET_KEY)).ok &&
    isWebhookSecret(readDevVar(text, WEBHOOK_SECRET))
  );
}

/** Hide every Stripe secret in a line of output before it reaches a terminal or a log. */
export function maskSecrets(line) {
  return String(line).replace(
    /\b(sk|rk|whsec)_(test_|live_)?[A-Za-z0-9]+/g,
    (_match, kind, mode) => (kind === 'whsec' ? 'whsec_••••' : `${kind}_${mode ?? ''}••••`),
  );
}

/** The port `pnpm dev` gives the worker, read from apps/worker/package.json's dev script. */
export function workerDevPort(packageJson) {
  const script = packageJson?.scripts?.dev ?? '';
  const match = /--port[ =](\d{2,5})\b/.exec(script);
  return match ? Number(match[1]) : 8787;
}

/** Where the student copies the test Secret key; opened next to the connect page. */
export const STRIPE_API_KEYS_URL = 'https://dashboard.stripe.com/test/apikeys';

/**
 * Places to look for the Stripe CLI, in order. A fresh `winget install` is not on the PATH of
 * programs that were already running (such as Claude), so the usual install folders follow.
 * On a Mac, Claude may start without Homebrew's folder on its PATH, and Stripe's own installer
 * uses ~/.stripe/bin, which needs neither Homebrew nor an administrator password.
 */
export function stripeCliCandidates(platform, env, wingetPackages = []) {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? '';
    return [
      'stripe',
      ...(local ? [`${local}\\Microsoft\\WinGet\\Links\\stripe.exe`] : []),
      ...wingetPackages
        .filter((name) => name.startsWith('Stripe.StripeCli_'))
        .map((name) => `${local}\\Microsoft\\WinGet\\Packages\\${name}\\stripe.exe`),
    ];
  }
  const own = env.HOME ? [`${env.HOME}/.stripe/bin/stripe`] : [];
  if (platform === 'darwin') {
    return ['stripe', ...own, '/opt/homebrew/bin/stripe', '/usr/local/bin/stripe'];
  }
  return ['stripe', ...own, '/usr/local/bin/stripe', '/usr/bin/stripe'];
}

/** Chrome first (the student is signed in to Stripe there), then the default browser. */
export function chromeCandidates(platform, env) {
  if (platform === 'win32') {
    return [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]
      .filter(Boolean)
      .map((root) => `${root}\\Google\\Chrome\\Application\\chrome.exe`);
  }
  if (platform === 'darwin') {
    // Without an administrator password, people drag Chrome to their own Applications folder.
    const app = '/Applications/Google Chrome.app';
    return env.HOME ? [app, `${env.HOME}${app}`] : [app];
  }
  return [];
}

/** The Stripe CLI command that runs on this computer, or undefined when it isn't installed. */
export function findStripeCli() {
  let packages = [];
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    try {
      packages = readdirSync(join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages'));
    } catch {
      packages = [];
    }
  }
  return stripeCliCandidates(process.platform, process.env, packages).find((command) => {
    const result = spawnSync(command, ['--version'], { encoding: 'utf8', windowsHide: true });
    return !result.error && result.status === 0;
  });
}
