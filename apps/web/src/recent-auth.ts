export async function verifyRecentAuthentication(
  password: string,
  totpCode?: string,
): Promise<void> {
  const response = await fetch('/api/account/recent-auth', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password, ...(totpCode ? { totpCode: totpCode.trim() } : {}) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error('RECENT_AUTH_REJECTED');
  let body: { authenticatedAt?: unknown } | null;
  try {
    body = (await response.json()) as { authenticatedAt?: unknown } | null;
  } catch {
    throw new Error('RECENT_AUTH_RESPONSE_INVALID');
  }
  if (
    typeof body?.authenticatedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T/.test(body.authenticatedAt) ||
    !Number.isFinite(Date.parse(body.authenticatedAt))
  )
    throw new Error('RECENT_AUTH_RESPONSE_INVALID');
  // Verification only. Do not automatically retry any privileged mutation.
}
