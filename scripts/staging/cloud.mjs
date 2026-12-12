/**
 * The three services the setup commands talk to: Cloudflare, Resend and Stripe. Every function
 * takes its `fetch` so tests never reach the internet.
 * Errors carry a Thai sentence for the owner and never a key or a response body.
 */
import { createHash, randomBytes } from 'node:crypto';

import { resendOwnerEmail } from './lib.mjs';

/** A problem the owner or the assistant can act on. `exit` becomes the command's exit code. */
export class SetupError extends Error {
  constructor(message, exit = 1) {
    super(message);
    this.name = 'SetupError';
    this.exit = exit;
  }
}

const TIMEOUT_MS = 30_000;
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(fetcher, service, url, init) {
  try {
    return await fetcher(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new SetupError(`ต่อ ${service} ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง`);
  }
}

/** Cloudflare API calls for one account (and its /zones), with Wrangler's sign-in or a token. */
export function cloudflare({ fetch: fetcher, getToken, accountId }) {
  return async function call(method, path, body) {
    const response = await request(
      fetcher,
      'Cloudflare',
      `https://api.cloudflare.com/client/v4${path.startsWith('/zones') ? '' : `/accounts/${accountId}`}${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${await getToken()}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
    const payload = await response.json().catch(() => ({}));
    const code = payload.errors?.[0]?.code;
    return { ok: response.ok && payload.success !== false, status: response.status, code, payload };
  };
}

/** Turn a failed Cloudflare answer into an error that says what to do. */
export function cloudflareError(what, result) {
  if (result.status === 401 || result.status === 403)
    return new SetupError(
      `Cloudflare ไม่อนุญาตให้${what} (${result.status}) ให้ล็อกอิน Wrangler ใหม่ (wrangler login) แล้วรันคำสั่งเดิม`,
      3,
    );
  return new SetupError(
    `Cloudflare ${what}ไม่สำเร็จ (${result.status}${result.code ? ` รหัส ${result.code}` : ''})`,
  );
}

/** The Worker a domain is connected to: '' for none. */
export async function connectedTo(api, hostname) {
  const result = await api('GET', `/workers/domains?hostname=${encodeURIComponent(hostname)}`);
  if (!result.ok) throw cloudflareError('อ่านการผูกโดเมน ', result);
  return (
    (result.payload.result ?? []).find((domain) => domain.hostname === hostname)?.service ?? ''
  );
}

/** Every page of a Cloudflare list, so nothing that exists is overlooked. */
export async function listAll(api, path, what) {
  const all = [];
  for (let page = 1; page <= 100; page += 1) {
    const result = await api(
      'GET',
      `${path}${path.includes('?') ? '&' : '?'}per_page=50&page=${page}`,
    );
    if (!result.ok) throw cloudflareError(what, result);
    const rows = result.payload.result ?? [];
    all.push(...rows);
    const pages = result.payload.result_info?.total_pages;
    if (pages ? page >= pages : rows.length < 50) return all;
  }
  throw new SetupError(`Cloudflare ${what}ไม่ครบ ลองอีกครั้ง`);
}

/** The id of a pasted Cloudflare token, or null when Cloudflare doesn't know the token. */
export async function cloudflareTokenId(fetcher, accountId, token) {
  for (const path of ['user/tokens/verify', `accounts/${accountId}/tokens/verify`]) {
    const response = await request(
      fetcher,
      'Cloudflare',
      `https://api.cloudflare.com/client/v4/${path}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const payload = await response.json().catch(() => ({}));
    if (response.ok && payload.result?.status === 'active' && payload.result.id)
      return payload.result.id;
  }
  return null;
}

/**
 * Write and delete one tiny file in every bucket with the derived keys, the same way the shop
 * uploads clips. A new token can take a few seconds to work, so refusals are retried.
 */
export async function r2KeysWork({ fetch: fetcher, AwsClient, accountId, credentials, buckets }) {
  const client = new AwsClient({
    accessKeyId: credentials.R2_ACCESS_KEY_ID,
    secretAccessKey: credentials.R2_SECRET_ACCESS_KEY,
    region: 'auto',
    service: 's3',
  });
  const name = `setup-check/${randomBytes(8).toString('hex')}`;
  const send = async (method, bucket) => {
    const signed = await client.sign(
      `https://${accountId}.r2.cloudflarestorage.com/${bucket}/${name}`,
      { method, ...(method === 'PUT' ? { body: 'ok' } : {}) },
    );
    return request(fetcher, 'Cloudflare R2', signed.url, {
      method,
      headers: Object.fromEntries(signed.headers),
      ...(method === 'PUT' ? { body: 'ok' } : {}),
    });
  };
  for (const bucket of buckets) {
    let works = false;
    for (let attempt = 0; attempt < 6 && !works; attempt += 1) {
      if (attempt) await wait(3_000);
      works = (await send('PUT', bucket)).ok;
    }
    if (!works) return false;
    await send('DELETE', bucket);
  }
  return true;
}

const RESEND = 'https://api.resend.com';
const json = { 'Content-Type': 'application/json' };
const form = { 'Content-Type': 'application/x-www-form-urlencoded' };

/**
 * Start Resend's browser sign-in (OAuth with PKCE,
 * https://resend.com/docs/guides/building-a-resend-oauth-client). The owner presses Allow; the
 * access it gives lasts minutes and is handed back once the sending key exists.
 */
export async function startResendSignIn(fetcher, redirectUri, shopName) {
  const response = await request(fetcher, 'Resend', `${RESEND}/oauth/register`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({
      client_name: `${shopName} (ร้านในเครื่องนี้)`.slice(0, 200),
      redirect_uris: [redirectUri],
      scope: 'full_access',
      token_endpoint_auth_method: 'none',
    }),
  });
  const { client_id: clientId } = await response.json().catch(() => ({}));
  if (!response.ok || !clientId)
    throw new SetupError('เปิดหน้าอนุญาตของ Resend ไม่ได้ ให้ใช้วิธีวางคีย์เองข้างล่าง');
  const verifier = randomBytes(64).toString('base64url');
  const state = randomBytes(24).toString('base64url');
  const url = new URL(`${RESEND}/oauth/authorize`);
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: 'full_access',
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return { clientId, redirectUri, state, url: url.href, verifier };
}

/**
 * Finish the sign-in. The access lasts 15 minutes and is renewed while the setup still works;
 * `close` gives it back.
 */
export async function openResend(fetcher, signIn, code, now = Date.now) {
  let access = {};
  let until = 0;
  const post = (path, fields) =>
    request(fetcher, 'Resend', `${RESEND}/oauth/${path}`, {
      method: 'POST',
      headers: form,
      body: new URLSearchParams({ client_id: signIn.clientId, ...fields }).toString(),
    });
  async function grant(fields) {
    const response = await post('token', fields);
    const next = await response.json().catch(() => ({}));
    if (!response.ok || !next.access_token)
      throw new SetupError('Resend ยังไม่อนุญาต กดเชื่อม Resend แล้วกด Allow อีกครั้ง');
    access = { ...access, ...next };
    until = now() + ((next.expires_in ?? 900) - 180) * 1000;
  }
  await grant({
    grant_type: 'authorization_code',
    code,
    redirect_uri: signIn.redirectUri,
    code_verifier: signIn.verifier,
  });
  return {
    async call(method, path, body) {
      if (now() >= until && access.refresh_token)
        await grant({ grant_type: 'refresh_token', refresh_token: access.refresh_token });
      const response = await request(fetcher, 'Resend', `${RESEND}${path}`, {
        method,
        headers: { ...(body ? json : {}), Authorization: `Bearer ${access.access_token}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return {
        ok: response.ok,
        status: response.status,
        payload: await response.json().catch(() => ({})),
      };
    },
    async close() {
      if (access.refresh_token)
        await post('revoke', { token: access.refresh_token }).catch(() => {});
      access = {};
    },
  };
}

/** Create a key that can only send email, for one domain when `domainId` is given. */
export async function newSendingKey(resend, name, domainId) {
  const created = await resend.call('POST', '/api-keys', {
    name: name.slice(0, 50),
    permission: 'sending_access',
    ...(domainId ? { domain_id: domainId } : {}),
  });
  if (!created.ok || !created.payload.token)
    throw new SetupError('Resend สร้างคีย์ไม่สำเร็จ ให้ใช้วิธีวางคีย์เองข้างล่าง');
  return created.payload.token;
}

/** The test shop's sign-in: one sending key, then the access goes straight back. */
export async function createResendKey(fetcher, signIn, code, name) {
  const resend = await openResend(fetcher, signIn, code);
  try {
    return await newSendingKey(resend, name);
  } finally {
    await resend.close();
  }
}

/** The sender domain in this Resend account, added when it isn't there yet, with its records. */
export async function resendDomain(resend, name) {
  const listed = await resend.call('GET', '/domains?limit=100');
  if (!listed.ok) throw new SetupError(`Resend อ่านรายการโดเมนไม่สำเร็จ (${listed.status})`);
  const known = (listed.payload.data ?? []).find((domain) => domain.name === name);
  const result = known
    ? await resend.call('GET', `/domains/${known.id}`)
    : await resend.call('POST', '/domains', { name, region: 'ap-northeast-1' });
  if (result.ok && result.payload.id) return result.payload;
  throw new SetupError(
    /registered already|already (exists|registered)/i.test(result.payload.message ?? '')
      ? `โดเมน ${name} ถูกเพิ่มไว้ในบัญชี Resend อีกบัญชีแล้ว ให้กดอนุญาตด้วยบัญชีนั้น หรือลบโดเมนนี้ออกจากบัญชีเก่าก่อน`
      : `Resend เพิ่มโดเมน ${name} ไม่สำเร็จ (${result.status}) บัญชีฟรีมีได้ 3 โดเมน ถ้าเต็มแล้วให้ลบโดเมนที่ไม่ใช้ก่อน`,
  );
}

/** Verified, or verified for sending while a feature the shop doesn't use is not. */
function canSend({ status, records = [] }) {
  if (['verified', 'partially_verified'].includes(status)) return true;
  const sending = records.filter(({ record }) => /^(spf|dkim)$/i.test(record ?? ''));
  return (
    status === 'partially_failed' &&
    sending.length > 0 &&
    sending.every((record) => record.status === 'verified')
  );
}

/** Ask Resend to check the DNS records until the domain can send. False when time runs out. */
export async function resendDomainVerified(resend, id, { wait: pause, now, limit }) {
  const until = now() + limit;
  await resend.call('POST', `/domains/${id}/verify`);
  for (;;) {
    const { ok, payload } = await resend.call('GET', `/domains/${id}`);
    if (ok && canSend(payload)) return true;
    if (now() >= until) return false;
    await pause(10_000);
    if (
      ok &&
      ['failed', 'partially_failed', 'temporary_failure', 'not_started'].includes(payload.status)
    )
      await resend.call('POST', `/domains/${id}/verify`);
  }
}

/** Send the owner one email from the real sender, to know that customers will get theirs. */
export async function sendFirstEmail(fetcher, { key, from, to, shopName, wait: pause = wait }) {
  let last = '';
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (attempt) await pause(5_000);
    const response = await request(fetcher, 'Resend', `${RESEND}/emails`, {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        from,
        to: [to],
        subject: `${shopName}: อีเมลของร้านจริงพร้อมแล้ว`,
        text: 'อีเมลนี้ส่งจากขั้นเปิดร้านจริงของคุณ ถ้าได้รับ แปลว่าลูกค้าจะได้อีเมลจากร้านด้วย ไม่ต้องทำอะไรต่อ',
      }),
    });
    if (response.ok) return;
    last = (await response.json().catch(() => ({}))).message ?? '';
  }
  throw new SetupError(
    /not verified/i.test(last)
      ? `โดเมนผู้ส่งใน ${from} ยังไม่ Verified ใน Resend รอให้ยืนยันเสร็จแล้วลองอีกครั้ง`
      : 'Resend ไม่ยอมส่งอีเมลด้วยคีย์นี้ ตรวจว่าบัญชี Resend ใช้งานได้ แล้วลองอีกครั้ง',
  );
}

/**
 * Send one test email and learn which address this Resend account may send to. Without a domain
 * Resend delivers only to its own account email and names it when asked for another one.
 */
export async function findResendInbox(fetcher, { key, from, guess, shopName }) {
  let to = guess;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await request(fetcher, 'Resend', `${RESEND}/emails`, {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        from,
        to: [to],
        subject: `${shopName}: เชื่อมอีเมลร้านแล้ว`,
        text: 'อีเมลนี้ส่งจากขั้นตั้งค่าเว็บเดโมของร้านคุณ ถ้าได้รับ แปลว่าร้านส่งอีเมลได้แล้ว ไม่ต้องทำอะไรต่อ',
      }),
    });
    if (response.ok) return to.toLowerCase();
    const { message } = await response.json().catch(() => ({}));
    const owner = resendOwnerEmail(message);
    if (owner && owner !== to) to = owner;
    // A key made a moment ago, or a short rate limit: try again.
    else if (response.status === 401 || response.status === 429) await wait(2_000);
    else break;
  }
  throw new SetupError(
    'Resend ไม่ยอมส่งอีเมลด้วยคีย์นี้ เปิดดูว่าบัญชี Resend ยืนยันอีเมลแล้ว แล้วลองอีกครั้ง',
  );
}

/** Stripe API calls with form-encoded bodies, as Stripe expects. */
export function stripe({ fetch: fetcher, key }) {
  return async function call(method, path, body) {
    const response = await request(fetcher, 'Stripe', `https://api.stripe.com/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? form : {}) },
      ...(body ? { body: new URLSearchParams(body).toString() } : {}),
    });
    return {
      ok: response.ok,
      status: response.status,
      payload: await response.json().catch(() => ({})),
    };
  };
}
