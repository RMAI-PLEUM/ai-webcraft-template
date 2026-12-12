/**
 * Pure helpers for `pnpm staging:setup` and `pnpm staging:stripe`. Nothing here touches the
 * network, the disk or a terminal, and nothing here knows about the production environment.
 */
import { createHash } from 'node:crypto';

/** Values of the "staging" part of apps/worker/wrangler.jsonc that the setup reads or fills in. */
const STAGING_KEYS = [
  'name',
  'APP_NAME',
  'MAIL_FROM',
  'MAIL_TEST_RECIPIENT_EMAIL',
  'MEDIA_DELIVERY_BUCKET',
  'MEDIA_FILES_BUCKET',
  'MEDIA_MASTER_BUCKET',
  'PUBLIC_APP_URL',
  'R2_ACCOUNT_ID',
  'TURNSTILE_SITE_KEY',
  'database_id',
  'database_name',
];

/** The tokens of a JSONC text that matter here: strings and punctuation, never comments. */
function* tokens(text, from = 0, to = text.length) {
  let index = from;
  while (index < to) {
    const char = text[index];
    if (char === '/' && text[index + 1] === '/') {
      const end = text.indexOf('\n', index);
      index = end === -1 ? to : end + 1;
    } else if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      index = end === -1 ? to : end + 2;
    } else if (char === '"') {
      let end = index + 1;
      while (end < to && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      yield { type: 'string', start: index, end: end + 1 };
      index = end + 1;
    } else {
      if ('{}[]:,'.includes(char)) yield { type: char, start: index, end: index + 1 };
      index += 1;
    }
  }
}

/** Where the object at env.<environment> starts and ends, or null. */
function environmentRange(text, environment) {
  const path = [];
  let key = null;
  let last = null;
  let start = -1;
  for (const token of tokens(text)) {
    if (token.type === 'string') last = token;
    else if (token.type === ':') key = last ? JSON.parse(text.slice(last.start, last.end)) : null;
    else if (token.type === '{' || token.type === '[') {
      path.push(key);
      key = null;
      if (path.length === 3 && path[1] === 'env' && path[2] === environment) start = token.end;
    } else if (token.type === '}' || token.type === ']') {
      if (path.length === 3 && start !== -1) return { start, end: token.start };
      path.pop();
    }
    if (token.type !== 'string') last = null;
  }
  return null;
}

function stringValue(text, range, name) {
  let previous = null;
  let key = null;
  for (const token of tokens(text, range.start, range.end)) {
    if (token.type === ':') key = previous;
    else if (token.type === 'string' && key !== null) {
      if (JSON.parse(text.slice(key.start, key.end)) === name) return token;
      key = null;
    } else if (token.type !== 'string') key = null;
    previous = token.type === 'string' ? token : null;
  }
  return null;
}

/** A value nobody has filled in yet. */
export function isPlaceholder(value) {
  return !value || value.includes('REPLACE_');
}

/**
 * The staging settings the setup works with. A value that is missing is ''.
 *
 * @param {string} text wrangler.jsonc
 * @returns {Record<string, string>}
 */
export function readStaging(text) {
  const range = environmentRange(text, 'staging');
  return Object.fromEntries(
    STAGING_KEYS.map((name) => {
      const token = range && stringValue(text, range, name);
      return [name, token ? JSON.parse(text.slice(token.start, token.end)) : ''];
    }),
  );
}

/**
 * Change staging settings in place. Comments, other environments and line endings stay as they are.
 *
 * @param {string} text wrangler.jsonc
 * @param {Record<string, string>} values
 */
export function writeStaging(text, values) {
  let next = text;
  for (const [name, value] of Object.entries(values)) {
    const range = environmentRange(next, 'staging');
    const token = range && stringValue(next, range, name);
    if (!token) throw new Error(`wrangler.jsonc: staging.${name} not found`);
    next = next.slice(0, token.start) + JSON.stringify(value) + next.slice(token.end);
  }
  return next;
}

/** A Worker name that can be the first part of a workers.dev address. */
export function isWorkerName(name) {
  return /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(name);
}

export function siteAddress(name, subdomain) {
  return `https://${name}.${subdomain}.workers.dev`;
}

/** The sender line of the test shop: Resend's own test sender, which needs no domain. */
export function testMailFrom(shopName) {
  const name = shopName
    .replace(/[<>"\\,;:@\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${name || 'Course Shop'} <onboarding@resend.dev>`;
}

/** The R2 CORS rules of infra/r2-cors/staging-media.json for this shop's address. */
export function corsRules(template, address) {
  const rules = structuredClone(template.rules);
  for (const rule of rules) rule.allowed.origins = [address];
  return { rules };
}

/**
 * Cloudflare's "create token" page with the one permission the shop needs already chosen
 * (https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/).
 */
export function cloudflareTokenUrl(accountId, workerName) {
  const url = new URL('https://dash.cloudflare.com/profile/api-tokens');
  url.searchParams.set(
    'permissionGroupKeys',
    JSON.stringify([{ key: 'workers_r2', type: 'edit' }]),
  );
  url.searchParams.set('accountId', accountId);
  url.searchParams.set('zoneId', 'all');
  url.searchParams.set('name', `${workerName} clips`);
  return url.href.replaceAll('+', '%20');
}

/**
 * @param {unknown} raw
 * @returns {{ ok: true, value: string } | { ok: false, message: string }}
 */
export function classifyCloudflareToken(raw) {
  const value = typeof raw === 'string' ? raw.trim().replace(/^["']|["']$/g, '') : '';
  const refuse = (message) => ({ ok: false, message });
  if (!value) return refuse('ยังไม่ได้ก๊อปโทเค็น กด Copy ในหน้า Cloudflare ก่อน');
  if (/^(sk|rk|pk)_|^whsec_/.test(value))
    return refuse('นี่คือคีย์ของ Stripe ให้ก๊อปโทเค็นจากหน้า Cloudflare');
  if (/^re_/.test(value)) return refuse('นี่คือคีย์ของ Resend ให้ก๊อปโทเค็นจากหน้า Cloudflare');
  if (/\s/.test(value) || value.startsWith('http'))
    return refuse('ก๊อปมาไม่ตรงช่อง ในหน้า Cloudflare ให้กดปุ่ม Copy ข้างโทเค็นตัวยาว');
  if (/^[0-9a-f]{32}$/.test(value) || /^[0-9a-f]{64}$/.test(value))
    return refuse('นี่คือ Access Key ไม่ใช่โทเค็น ให้เปิดหน้า Cloudflare จากปุ่มในหน้านี้');
  if (!/^[A-Za-z0-9_-]{40,200}$/.test(value))
    return refuse('โทเค็นไม่ครบ ให้กดปุ่ม Copy ในหน้า Cloudflare อีกครั้ง');
  return { ok: true, value };
}

/**
 * The S3 keys R2 derives from an API token: its id, and the SHA-256 of its value
 * (https://developers.cloudflare.com/r2/api/tokens/#get-s3-api-credentials-from-an-api-token).
 */
export function r2Credentials(tokenId, tokenValue) {
  return {
    R2_ACCESS_KEY_ID: tokenId,
    R2_SECRET_ACCESS_KEY: createHash('sha256').update(tokenValue).digest('hex'),
  };
}

/** @returns {{ ok: true, value: string } | { ok: false, message: string }} */
export function classifyResendKey(raw) {
  const value = typeof raw === 'string' ? raw.trim().replace(/^["']|["']$/g, '') : '';
  if (!value) return { ok: false, message: 'ยังไม่ได้วางคีย์' };
  if (!/^re_[A-Za-z0-9_-]{16,200}$/.test(value))
    return { ok: false, message: 'คีย์ของ Resend ต้องขึ้นต้นด้วย re_ ให้ก๊อปใหม่ทั้งบรรทัด' };
  return { ok: true, value };
}

/**
 * Resend's test sender reaches only the account owner, and the refusal names that address:
 * "You can only send testing emails to your own email address (you@example.com)."
 */
export function resendOwnerEmail(message) {
  const match =
    /your own email address \(\s*`?([^\s()`<>]+@[^\s()`<>]+\.[^\s()`<>]+?)`?\s*\)/i.exec(
      String(message ?? ''),
    );
  return match ? match[1].toLowerCase() : null;
}

/** Hide anything that looks like a credential before a line reaches a terminal or a log. */
export function maskSecrets(text) {
  return String(text)
    .replace(/\b(sk|rk)_(test|live)_[A-Za-z0-9]+/g, '$1_$2_••••')
    .replace(/\b(whsec|re|cfut|cfat|cfoat|cfort)_[A-Za-z0-9_-]{6,}/g, '$1_••••')
    .replace(/(Bearer\s+)[^\s"']+/gi, '$1••••')
    .replace(/\b[0-9a-f]{64}\b/g, '••••');
}

/** Read `--name value` and `--flag` arguments; anything unknown is an error, not a guess. */
export function parseArguments(argv, { flags, values }) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index].replace(/^--/, '');
    if (argv[index] === '--') continue;
    if (argv[index].startsWith('--') && flags.includes(name)) result[name] = true;
    else if (argv[index].startsWith('--') && values.includes(name) && argv[index + 1])
      result[name] = argv[(index += 1)];
    else throw new Error(`ไม่รู้จักคำสั่งย่อย ${argv[index]}`);
  }
  return result;
}
