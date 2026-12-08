import type { RuntimeConfig } from '@lms/config';

import { AppError } from '../errors';

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function sha256(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

export function generateOpaqueToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function generateInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export async function sealCommunicationPayload(payload: string, secret: string): Promise<string> {
  const keyMaterial = await crypto.subtle.digest('SHA-256', encoder.encode(secret));
  const key = await crypto.subtle.importKey('raw', keyMaterial, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { iv, name: 'AES-GCM' },
    key,
    encoder.encode(payload),
  );
  return `${toBase64(iv)}.${toBase64(new Uint8Array(ciphertext))}`;
}

export async function openCommunicationPayload(value: string, secret: string): Promise<string> {
  try {
    const parts = value.split('.');
    if (parts.length !== 2) throw new Error('INVALID');
    const decode = (text: string) =>
      Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
    const iv = decode(parts[0]!);
    if (iv.length !== 12) throw new Error('INVALID');
    const key = await crypto.subtle.importKey(
      'raw',
      await crypto.subtle.digest('SHA-256', encoder.encode(secret)),
      'AES-GCM',
      false,
      ['decrypt'],
    );
    return new TextDecoder().decode(
      await crypto.subtle.decrypt({ iv, name: 'AES-GCM' }, key, decode(parts[1]!)),
    );
  } catch {
    throw new Error('COMMUNICATION_PAYLOAD_INVALID');
  }
}

export interface TurnstileVerifier {
  verify(token: string, remoteIp?: string): Promise<boolean>;
}

export function createTurnstileVerifier(config: RuntimeConfig): TurnstileVerifier {
  if (config.turnstileMode === 'test') {
    return { verify: async (token) => Promise.resolve(token === 'local-turnstile-pass') };
  }

  return {
    async verify(token, remoteIp) {
      const body = new FormData();
      body.set('secret', config.turnstileSecretKey);
      body.set('response', token);
      if (remoteIp) body.set('remoteip', remoteIp);
      const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        body,
        method: 'POST',
      });
      if (!response.ok) return false;
      const result = (await response.json()) as { success?: boolean };
      return result.success === true;
    },
  };
}

export async function requireTurnstile(
  config: RuntimeConfig,
  token: string | undefined,
  remoteIp?: string,
): Promise<void> {
  if (!token || !(await createTurnstileVerifier(config).verify(token, remoteIp))) {
    throw new AppError(
      'TURNSTILE_FAILED',
      'The security challenge could not be verified',
      403,
      'authorization',
    );
  }
}

export async function enforceRateLimit(
  database: D1Database,
  scope: string,
  subject: string,
  options: { limit: number; windowSeconds: number },
): Promise<void> {
  const subjectHash = await sha256(subject);
  const now = Math.floor(Date.now() / 1_000);
  const row = await database
    .prepare(
      'SELECT count, window_started_at, blocked_until FROM app_rate_limit WHERE scope = ? AND subject_hash = ?',
    )
    .bind(scope, subjectHash)
    .first<{ blocked_until: number | null; count: number; window_started_at: number }>();

  if (row?.blocked_until && row.blocked_until > now) {
    throw new AppError('RATE_LIMITED', 'Please wait before trying again', 429, 'authorization');
  }

  const inWindow = row && now - row.window_started_at < options.windowSeconds;
  const count = inWindow ? row.count + 1 : 1;
  const windowStartedAt = inWindow ? row.window_started_at : now;
  const blockedUntil = count > options.limit ? now + options.windowSeconds : null;
  await database
    .prepare(
      `INSERT INTO app_rate_limit
       (scope, subject_hash, window_started_at, count, blocked_until, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope, subject_hash) DO UPDATE SET
         window_started_at = excluded.window_started_at,
         count = excluded.count,
         blocked_until = excluded.blocked_until,
         updated_at = excluded.updated_at`,
    )
    .bind(scope, subjectHash, windowStartedAt, count, blockedUntil, new Date().toISOString())
    .run();

  if (blockedUntil) {
    throw new AppError('RATE_LIMITED', 'Please wait before trying again', 429, 'authorization');
  }
}

export function clientIp(request: Request): string {
  return request.headers.get('cf-connecting-ip') ?? 'unavailable';
}

export async function loginChallengeRequired(
  database: D1Database,
  subject: string,
): Promise<boolean> {
  const row = await database
    .prepare(
      `SELECT count, window_started_at FROM app_rate_limit
       WHERE scope = 'FAILED_LOGIN' AND subject_hash = ?`,
    )
    .bind(await sha256(subject))
    .first<{ count: number; window_started_at: number }>();
  return Boolean(row && row.count >= 3 && Date.now() / 1_000 - row.window_started_at < 15 * 60);
}

export async function recordLoginOutcome(
  database: D1Database,
  subject: string,
  success: boolean,
): Promise<void> {
  const subjectHash = await sha256(subject);
  if (success) {
    await database
      .prepare("DELETE FROM app_rate_limit WHERE scope = 'FAILED_LOGIN' AND subject_hash = ?")
      .bind(subjectHash)
      .run();
    return;
  }
  const now = Math.floor(Date.now() / 1_000);
  await database
    .prepare(
      `INSERT INTO app_rate_limit
       (scope, subject_hash, window_started_at, count, blocked_until, updated_at)
       VALUES ('FAILED_LOGIN', ?, ?, 1, NULL, ?)
       ON CONFLICT(scope, subject_hash) DO UPDATE SET
         window_started_at = CASE
           WHEN excluded.window_started_at - app_rate_limit.window_started_at >= 900
           THEN excluded.window_started_at ELSE app_rate_limit.window_started_at END,
         count = CASE
           WHEN excluded.window_started_at - app_rate_limit.window_started_at >= 900
           THEN 1 ELSE app_rate_limit.count + 1 END,
         updated_at = excluded.updated_at`,
    )
    .bind(subjectHash, now, new Date().toISOString())
    .run();
}
