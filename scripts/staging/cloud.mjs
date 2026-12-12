/**
 * The three services `pnpm staging:setup` and `pnpm staging:stripe` talk to: Cloudflare, Resend
 * and Stripe (test mode). Every function takes its `fetch` so tests never reach the internet.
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

/** Cloudflare API calls with the sign-in Wrangler already has on this computer. */
export function cloudflare({ fetch: fetcher, getToken, accountId }) {
  return async function call(method, path, body) {
    const response = await request(
      fetcher,
      'Cloudflare',
      `https://api.cloudflare.com/client/v4/accounts/${accountId}${path}`,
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

/** Finish the sign-in: create a key that can only send email, then give the access back. */
export async function createResendKey(fetcher, signIn, code, name) {
  const exchange = await request(fetcher, 'Resend', `${RESEND}/oauth/token`, {
    method: 'POST',
    headers: form,
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: signIn.clientId,
      code,
      redirect_uri: signIn.redirectUri,
      code_verifier: signIn.verifier,
    }).toString(),
  });
  const access = await exchange.json().catch(() => ({}));
  if (!exchange.ok || !access.access_token)
    throw new SetupError('Resend ยังไม่อนุญาต กดเชื่อม Resend แล้วกด Allow อีกครั้ง');
  try {
    const created = await request(fetcher, 'Resend', `${RESEND}/api-keys`, {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${access.access_token}` },
      body: JSON.stringify({ name: name.slice(0, 50), permission: 'sending_access' }),
    });
    const { token } = await created.json().catch(() => ({}));
    if (!created.ok || !token)
      throw new SetupError('Resend สร้างคีย์ไม่สำเร็จ ให้ใช้วิธีวางคีย์เองข้างล่าง');
    return token;
  } finally {
    if (access.refresh_token)
      await request(fetcher, 'Resend', `${RESEND}/oauth/revoke`, {
        method: 'POST',
        headers: form,
        body: new URLSearchParams({
          token: access.refresh_token,
          client_id: signIn.clientId,
        }).toString(),
      }).catch(() => {});
  }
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

/** Stripe API calls in test mode, with form-encoded bodies as Stripe expects. */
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
