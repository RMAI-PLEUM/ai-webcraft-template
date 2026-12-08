export class RecoveryError extends Error {
  constructor(readonly status?: number) {
    super('RECOVERY_NOT_CONFIRMED');
  }
}

export function readRecoveryToken(url: URL): string {
  if (url.searchParams.has('error')) return '';
  const token =
    new URLSearchParams(url.hash.slice(1)).get('token') ?? url.searchParams.get('token') ?? '';
  return /^[a-zA-Z0-9]{24}$/.test(token) ? token : '';
}

export async function requestActivationLink(email: string, turnstileToken: string): Promise<void> {
  if (!turnstileToken) throw new RecoveryError(403);
  const response = await fetch('/api/account/activation/resend', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), turnstileToken }),
    signal: AbortSignal.timeout(20_000),
  });
  const result = (await response.json().catch(() => null)) as { message?: unknown } | null;
  if (
    !response.ok ||
    result?.message !==
      "If this email has an account eligible for activation, we'll send new instructions."
  )
    throw new RecoveryError(response.status);
}

export async function submitRecovery(
  input: { email: string } | { token: string; newPassword: string },
  turnstileToken: string,
): Promise<void> {
  if (!turnstileToken) throw new RecoveryError(403);
  const reset = 'newPassword' in input;
  const response = await fetch(`/api/auth/${reset ? 'reset-password' : 'request-password-reset'}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'x-turnstile-token': turnstileToken },
    body: JSON.stringify(
      reset
        ? input
        : { email: input.email.trim(), redirectTo: `${window.location.origin}/reset-password` },
    ),
    signal: AbortSignal.timeout(20_000),
  });
  const result = (await response.json().catch(() => null)) as { status?: unknown } | null;
  if (!response.ok || result?.status !== true) throw new RecoveryError(response.status);
}

export function recoveryErrorMessage(error: unknown, reset: boolean): string {
  if (error instanceof RecoveryError && error.status === 429)
    return 'มีคำขอมากเกินไป กรุณารอสักครู่แล้วลองใหม่';
  if (error instanceof RecoveryError && error.status === 403)
    return 'กรุณายืนยันความปลอดภัยอีกครั้ง แล้วลองใหม่';
  if (reset && error instanceof RecoveryError && error.status === 400)
    return 'ลิงก์อาจหมดอายุหรือถูกใช้แล้ว กรุณาขอลิงก์ใหม่';
  return 'ยังยืนยันผลไม่ได้ กรุณาลองใหม่ หากตั้งรหัสแล้วแต่ไม่แน่ใจ ให้ลองเข้าสู่ระบบด้วยรหัสใหม่ก่อน';
}

export function activationErrorMessage(error: unknown): string {
  if (error instanceof RecoveryError && [403, 429].includes(error.status ?? 0))
    return recoveryErrorMessage(error, false);
  return 'ยังยืนยันการส่งไม่ได้ กรุณาตรวจอีเมลล่าสุดก่อนลองใหม่ ไม่ต้องสร้างบัญชีใหม่';
}
