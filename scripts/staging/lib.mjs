/**
 * Pure helpers for `pnpm staging:setup`, `pnpm staging:stripe`, `pnpm production:setup` and
 * `pnpm production:stripe`. Nothing here touches the network, the disk or a terminal.
 */
import { createHash } from 'node:crypto';

/** The test site and the real shop: their part of wrangler.jsonc, their name, their commands. */
export const STAGING = {
  env: 'staging',
  site: 'เว็บเดโม',
  setup: 'pnpm staging:setup',
  stripe: 'pnpm staging:stripe',
};
export const PRODUCTION = {
  env: 'production',
  site: 'ร้านจริง',
  setup: 'pnpm production:setup',
  stripe: 'pnpm production:stripe',
};

/** Values in one environment of apps/worker/wrangler.jsonc that the setup reads or fills in. */
const SETTINGS = [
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
 * The settings of one environment that the setup works with. A value that is missing is ''.
 *
 * @param {string} text wrangler.jsonc
 * @param {string} environment
 * @returns {Record<string, string>}
 */
export function readSettings(text, environment) {
  const range = environmentRange(text, environment);
  return Object.fromEntries(
    SETTINGS.map((name) => {
      const token = range && stringValue(text, range, name);
      return [name, token ? JSON.parse(text.slice(token.start, token.end)) : ''];
    }),
  );
}

/**
 * Change settings of one environment in place. Comments, other environments and line endings stay
 * as they are.
 *
 * @param {string} text wrangler.jsonc
 * @param {string} environment
 * @param {Record<string, string>} values
 */
export function writeSettings(text, environment, values) {
  let next = text;
  for (const [name, value] of Object.entries(values)) {
    const range = environmentRange(next, environment);
    const token = range && stringValue(next, range, name);
    if (!token) throw new Error(`wrangler.jsonc: ${environment}.${name} not found`);
    next = next.slice(0, token.start) + JSON.stringify(value) + next.slice(token.end);
  }
  return next;
}

export const readStaging = (text) => readSettings(text, 'staging');
export const writeStaging = (text, values) => writeSettings(text, 'staging', values);

/** The "routes" list of the real shop: where it starts and ends, and what it names. Or null. */
function productionRoutes(text, range) {
  const within = [...tokens(text, range.start, range.end)];
  let depth = 0;
  for (const [index, token] of within.entries()) {
    const name = token.type === 'string' && text.slice(token.start + 1, token.end - 1);
    if (depth === 0 && name === 'routes' && within[index + 1]?.type === ':') {
      const rest = within.slice(index + 2);
      let level = 0;
      const last = rest.findIndex(({ type }) => {
        if (type === '[') level += 1;
        else if (type === ']') level -= 1;
        return level === 0;
      });
      if (rest[0]?.type !== '[' || last === -1)
        throw new Error('wrangler.jsonc: routes is not a list');
      const list = [];
      let opened = null;
      for (const [at, part] of rest.slice(0, last).entries()) {
        if (part.type === '{') opened = part;
        else if (part.type === '}' && opened) {
          const item = { start: opened.end, end: part.start };
          const pattern = stringValue(text, item, 'pattern');
          const custom = /"custom_domain"\s*:\s*true/.test(text.slice(item.start, item.end));
          if (pattern)
            list.push({ pattern: JSON.parse(text.slice(pattern.start, pattern.end)), custom });
          opened = null;
        } else if (part.type === 'string' && !opened && rest[at + 1]?.type !== ':')
          list.push({ pattern: JSON.parse(text.slice(part.start, part.end)), custom: false });
      }
      return { start: rest[0].start, end: rest[last].end, list };
    }
    if (token.type === '{' || token.type === '[') depth += 1;
    else if (token.type === '}' || token.type === ']') depth -= 1;
  }
  return null;
}

/**
 * The addresses wrangler.jsonc already connects the real shop to.
 *
 * @param {string} text wrangler.jsonc
 * @returns {{ pattern: string, custom: boolean }[]}
 */
export function readDomainRoutes(text) {
  const range = environmentRange(text, 'production');
  return (range && productionRoutes(text, range)?.list) ?? [];
}

/**
 * Connect the real shop to its domain in wrangler.jsonc: fill in the commented "routes" line of
 * the template, or replace the list that is there. A list that already has the domain stays.
 *
 * @param {string} text wrangler.jsonc
 * @param {string} hostname
 */
export function writeDomainRoute(text, hostname) {
  const range = environmentRange(text, 'production');
  if (!range) throw new Error('wrangler.jsonc: env.production not found');
  const list = `[{ "pattern": ${JSON.stringify(hostname)}, "custom_domain": true }]`;
  const routes = productionRoutes(text, range);
  if (routes?.list.some(({ pattern, custom }) => custom && pattern === hostname)) return text;
  if (routes) return text.slice(0, routes.start) + list + text.slice(routes.end);
  const part = text.slice(range.start, range.end);
  const commented = /^([ \t]*)\/\/[ \t]*"routes"[^\r\n]*/m;
  const next = commented.test(part)
    ? part.replace(commented, (_line, indent) => `${indent}"routes": ${list},`)
    : `${text.includes('\r\n') ? '\r\n' : '\n'}      "routes": ${list},${part}`;
  return text.slice(0, range.start) + next + text.slice(range.end);
}

/** "https://Shop.com/" or "shop.com" as a plain host name, or '' when it isn't one. */
export function domainName(raw) {
  const value = String(raw ?? '').trim();
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return '';
  }
  const plain = url.pathname === '/' && !url.search && !url.hash && !url.port && !url.username;
  const host = url.hostname.replace(/\.$/, '');
  return plain && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host)
    ? host
    : '';
}

/** The Cloudflare zone a host name belongs to, or null. */
export function zoneOf(hostname, zones) {
  return (
    zones
      .filter(({ name }) => hostname === name || hostname.endsWith(`.${name}`))
      .sort((a, b) => b.name.length - a.name.length)[0] ?? null
  );
}

/**
 * The full DNS name of a record Resend asks for. Resend writes names relative to the bare domain
 * ("send.mail" for mail.shop.com). Whatever part of the sender domain the name ends with is taken
 * once, so "send", "send.mail.shop" (for mail.shop.co.th) and a full name work too.
 */
export function recordHost(name, senderDomain, zoneName) {
  const given = name.toLowerCase().replace(/\.$/, '');
  if (given === zoneName || given.endsWith(`.${zoneName}`)) return given;
  const labels = senderDomain.split('.');
  for (let count = labels.length; count > 0; count -= 1) {
    const part = labels.slice(0, count).join('.');
    if (given === part) return senderDomain;
    if (given.endsWith(`.${part}`)) return `${given.slice(0, -part.length)}${senderDomain}`;
  }
  return `${given}.${senderDomain}`;
}

/** Compare DNS values the way DNS does: quotes and split strings in TXT, case and final dots. */
export function sameDnsValue(type, a, b) {
  const plain = (value) =>
    type === 'TXT'
      ? value.trim().replace(/"\s+"/g, '').replace(/^"|"$/g, '')
      : value.trim().toLowerCase().replace(/\.$/, '');
  return plain(a) === plain(b);
}

/**
 * Which of Resend's records still have to be added to the domain, and which can't be because the
 * name is already used for something else. Nothing that exists is ever changed.
 *
 * @param {{ type: string, name: string, content: string, priority?: number }[]} wanted
 * @param {{ type: string, name: string, content: string }[]} existing
 */
export function planDnsRecords(wanted, existing) {
  const missing = [];
  const conflicts = [];
  for (const record of wanted) {
    const here = existing.filter(({ name }) => name.toLowerCase() === record.name);
    if (
      here.some(
        ({ type, content }) =>
          type === record.type && sameDnsValue(type, content ?? '', record.content),
      )
    )
      continue;
    const blocking = here.filter(
      ({ type }) => type === record.type || type === 'CNAME' || record.type === 'CNAME',
    );
    if (blocking.length) conflicts.push(...blocking);
    else missing.push(record);
  }
  return { missing, conflicts };
}

/** Records that already send visitors of this exact host name somewhere. */
export function websiteRecords(hostname, existing) {
  return existing.filter(
    ({ name, type }) =>
      name.toLowerCase() === hostname && ['A', 'AAAA', 'CNAME', 'HTTPS', 'NS'].includes(type),
  );
}

/** Records like *.shop.com that answer for this host name while it has no record of its own. */
export function wildcardRecords(hostname, existing) {
  return existing.filter(
    ({ name, type }) =>
      name.startsWith('*.') &&
      hostname.endsWith(name.slice(1).toLowerCase()) &&
      ['A', 'AAAA', 'CNAME'].includes(type),
  );
}

/**
 * The owner's email was mistyped and they never signed in: close the links already sent, then
 * change the address. Both touch only a shop whose single account is still waiting for its owner.
 */
const WAITING_OWNER = `SELECT u.id FROM "user" u JOIN app_account a ON a.user_id = u.id
  WHERE u.email = ? AND u.role = 'super_admin' AND a.status = 'PENDING_ACTIVATION'
    AND (SELECT COUNT(*) FROM "user") = 1`;
export const CLOSE_OWNER_LINKS = `UPDATE activation_token SET invalidated_at = ?
  WHERE used_at IS NULL AND invalidated_at IS NULL AND user_id IN (${WAITING_OWNER})`;
export const CHANGE_OWNER_EMAIL = `UPDATE "user" SET email = ? WHERE id IN (${WAITING_OWNER})`;

/** A Worker name that can be the first part of a workers.dev address. */
export function isWorkerName(name) {
  return /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(name);
}

export function siteAddress(name, subdomain) {
  return `https://${name}.${subdomain}.workers.dev`;
}

/** A sender line: the shop's name without characters that would break an email header. */
export function mailFrom(shopName, address) {
  const name = shopName
    .replace(/[<>"\\,;:@\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${name || 'Course Shop'} <${address}>`;
}

/** The sender of the test shop: Resend's own test sender, which needs no domain. */
export const testMailFrom = (shopName) => mailFrom(shopName, 'onboarding@resend.dev');

/** The R2 CORS rules of infra/r2-cors/ for this shop's address. */
export function corsRules(template, address) {
  const rules = structuredClone(template.rules);
  for (const rule of rules) rule.allowed.origins = [address];
  return { rules };
}

/**
 * Cloudflare's "create token" page with the permissions the shop needs already chosen: clip
 * storage, and for the real shop also the domain's DNS records
 * (https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/).
 */
export function cloudflareTokenUrl(accountId, workerName, { dns = false } = {}) {
  const url = new URL('https://dash.cloudflare.com/profile/api-tokens');
  url.searchParams.set(
    'permissionGroupKeys',
    JSON.stringify([
      { key: 'workers_r2', type: 'edit' },
      ...(dns ? [{ key: 'dns', type: 'edit' }] : []),
    ]),
  );
  url.searchParams.set('accountId', accountId);
  url.searchParams.set('zoneId', 'all');
  url.searchParams.set('name', `${workerName} ${dns ? 'clips and domain' : 'clips'}`);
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

/**
 * The key that takes real money. It is only ever typed into the page of `pnpm production:stripe`
 * and only ever stored as a Cloudflare secret of the real shop.
 *
 * @returns {{ ok: true, value: string, restricted: boolean } | { ok: false, message: string }}
 */
export function classifyLiveKey(raw) {
  const value = typeof raw === 'string' ? raw.trim().replace(/^["']|["']$/g, '') : '';
  const refuse = (message) => ({ ok: false, message });
  if (!value) return refuse('ยังไม่ได้ก๊อปคีย์ ก๊อปจากหน้า Stripe ก่อน');
  if (/^(sk|rk)_test_/.test(value))
    return refuse(
      'นี่คือคีย์ทดสอบ ร้านจริงใช้คีย์ที่ขึ้นต้นด้วย sk_live_ ออกจากโหมดทดสอบ (Sandbox) ในหน้า Stripe ก่อน',
    );
  if (/^pk_/.test(value))
    return refuse('นี่คือ Publishable key (pk_) ให้ก๊อป Secret key ที่ขึ้นต้นด้วย sk_live_ แทน');
  if (/^whsec_/.test(value))
    return refuse('นี่คือรหัส webhook ไม่ต้องใช้ ระบบสร้างให้เอง ให้ก๊อป Secret key (sk_live_)');
  if (/[•*]|\.\.\./.test(value))
    return refuse('คีย์นี้ถูกซ่อนอยู่ ก๊อปตอนที่ Stripe แสดงคีย์เต็ม หรือสร้างคีย์ใหม่');
  if (!/^(sk|rk)_live_[A-Za-z0-9]{16,}$/.test(value))
    return refuse('รูปแบบคีย์ไม่ถูก ให้ก๊อป Secret key ทั้งบรรทัด (ขึ้นต้นด้วย sk_live_)');
  return { ok: true, value, restricted: value.startsWith('rk_') };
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

/** What in shop.config.json is still the template's made-up instructor, email or sample pictures. */
export function sampleLeftovers({ instructor = {}, courses = {}, legal = {} }) {
  const found = [];
  if (/@example\.(com|org|net|test)$/i.test(legal.contactEmail?.trim() ?? ''))
    found.push(`อีเมลติดต่อร้าน (${legal.contactEmail.trim()} ใช้ไม่ได้จริง)`);
  if (/^(พิม|ต้น) ทำเป็น$/.test(instructor.name?.trim() ?? ''))
    found.push(`ชื่อ ประวัติ และรูปผู้สอน (${instructor.name.trim()} เป็นคนสมมติ)`);
  const pictures = Object.values(courses)
    .flatMap(({ poster, cover }) => [poster, cover])
    .filter((path) => path?.startsWith('/sample/')).length;
  if (pictures) found.push(`ภาพปกและโปสเตอร์ตัวอย่าง ${pictures} ภาพ`);
  return found;
}
