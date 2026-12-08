import {
  broadcastNavigationReset,
  clearNavigationCache,
  navigationGeneration,
  rememberNavigationIdentity,
} from './navigation-cache';
import { endThemePreview } from './shop-layout';

export interface SelfAccount {
  email: string;
  id: string;
  role: 'student' | 'admin' | 'super_admin';
  twoFactorEnabled: boolean;
  passwordOnlyAuthentication?: boolean;
}

export interface TotpEnrollment {
  totpURI: string;
  backupCodes: string[];
  manualKey: string;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

async function authPost(path: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await fetch(`/api/auth/${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error('AUTH_ACTION_FAILED');
  return response.json().catch(() => {
    throw new Error('AUTH_RESPONSE_INVALID');
  });
}

let pendingSelf: { generation: number; promise: Promise<SelfAccount> } | null = null;

export async function loadSelfAccount(signal?: AbortSignal): Promise<SelfAccount> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const generation = navigationGeneration();
  // Share only an in-flight read, never an authentication result. Each mounted
  // caller owns its cancellation; unmounting one header must not abort the gate.
  if (!pendingSelf || pendingSelf.generation !== generation) {
    const request = { generation, promise: fetchSelfAccount() };
    pendingSelf = request;
    void request.promise
      .finally(() => {
        if (pendingSelf === request) pendingSelf = null;
      })
      .catch(() => undefined);
  }
  const self = await pendingSelf.promise;
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return self;
}

async function fetchSelfAccount(): Promise<SelfAccount> {
  const ticket = navigationGeneration();
  const response = await fetch('/api/account/me', {
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) clearNavigationCache();
    throw new Error(response.status === 401 ? 'SIGN_IN_REQUIRED' : 'ACCOUNT_LOAD_FAILED');
  }
  const account = record(record(await response.json()).account);
  if (
    typeof account.email !== 'string' ||
    typeof account.id !== 'string' ||
    !['student', 'admin', 'super_admin'].includes(String(account.role)) ||
    typeof account.twoFactorEnabled !== 'boolean'
  )
    throw new Error('ACCOUNT_RESPONSE_INVALID');
  if (
    account.passwordOnlyAuthentication !== undefined &&
    typeof account.passwordOnlyAuthentication !== 'boolean'
  ) {
    throw new Error('ACCOUNT_RESPONSE_INVALID');
  }
  const self = account as unknown as SelfAccount;
  if (ticket === navigationGeneration()) rememberNavigationIdentity(self);
  return self;
}

export async function signOutAccount(): Promise<void> {
  // Signing out of a local template preview ends it, or it would sign straight back in.
  if (import.meta.env.DEV) endThemePreview();
  broadcastNavigationReset();
  const result = record(await authPost('sign-out', {}));
  if (result.success !== true) throw new Error('SIGN_OUT_NOT_CONFIRMED');
  // Confirm cookie-owned authentication is gone, not merely a successful HTTP response.
  try {
    await loadSelfAccount();
  } catch (cause) {
    if (cause instanceof Error && cause.message === 'SIGN_IN_REQUIRED') {
      broadcastNavigationReset();
      return;
    }
    throw new Error('SIGN_OUT_NOT_CONFIRMED', { cause });
  }
  throw new Error('SIGN_OUT_NOT_CONFIRMED');
}

export async function changeAccountPassword(
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const before = await loadSelfAccount();
  const result = record(
    await authPost('change-password', { currentPassword, newPassword, revokeOtherSessions: true }),
  );
  if (record(result.user).id !== before.id) throw new Error('PASSWORD_CHANGE_NOT_CONFIRMED');
  // Ignore the response token; the refreshed HttpOnly cookie is the only authentication carrier.
  const after = await loadSelfAccount();
  if (after.id !== before.id) throw new Error('PASSWORD_CHANGE_NOT_CONFIRMED');
}

export async function startTotpEnrollment(password: string): Promise<TotpEnrollment> {
  const result = record(await authPost('two-factor/enable', { password, method: 'totp' }));
  try {
    const uri = new URL(String(result.totpURI));
    const key = uri.searchParams.get('secret') ?? '';
    if (
      uri.protocol !== 'otpauth:' ||
      uri.hostname !== 'totp' ||
      !/^[A-Z2-7]+=*$/i.test(key) ||
      !Array.isArray(result.backupCodes) ||
      result.backupCodes.length === 0 ||
      !result.backupCodes.every((code) => typeof code === 'string' && code.length > 0)
    )
      throw new Error();
    return { totpURI: uri.toString(), manualKey: key, backupCodes: result.backupCodes as string[] };
  } catch {
    // Never include enrollment data in exceptions, logs or persisted state.
    throw new Error('ENROLLMENT_RESPONSE_INVALID');
  }
}

export async function verifySecondFactor(code: string, kind: 'totp' | 'backup' = 'totp') {
  const result = record(
    await authPost(kind === 'totp' ? 'two-factor/verify-totp' : 'two-factor/verify-backup-code', {
      code: code.trim(),
      trustDevice: false,
      ...(kind === 'backup' ? { disableSession: false } : {}),
    }),
  );
  // The pinned Better Auth API returns a session result or enrollment status.
  if (
    result.status !== true &&
    !(typeof result.token === 'string' && typeof record(result.user).id === 'string')
  )
    throw new Error('VERIFICATION_RESPONSE_INVALID');
  // Do not return or store the session token; authentication uses HttpOnly cookies.
}
