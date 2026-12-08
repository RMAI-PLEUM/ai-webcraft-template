import { parseEnvelope, symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';

/** Keep identity-only Google login from persisting a reusable ID token.
 * Access/refresh tokens remain usable by Better Auth, but only encrypted at rest.
 * This hook protects internal-adapter writes too, not only the OAuth callback.
 */
export async function protectOAuthWrite<
  T extends {
    accessToken?: string | null | undefined;
    refreshToken?: string | null | undefined;
    idToken?: string | null | undefined;
  },
>(account: T, secret: string): Promise<T> {
  const result = { ...account };
  for (const field of ['accessToken', 'refreshToken'] as const) {
    const value = account[field];
    if (!value) continue;
    let plaintext = value;
    const envelope = parseEnvelope(value);
    if (envelope || /^[0-9a-f]+$/i.test(value)) {
      try {
        plaintext = await symmetricDecrypt({ key: secret, data: envelope?.ciphertext ?? value });
      } catch {
        // A malformed envelope is not a new plaintext provider token.
        if (value.startsWith('$ba$')) throw new Error('OAUTH_TOKEN_STORAGE_INVALID');
      }
    } else if (value.startsWith('$ba$')) throw new Error('OAUTH_TOKEN_STORAGE_INVALID');
    result[field] = await symmetricEncrypt({ key: secret, data: plaintext });
  }
  if ('idToken' in account) result.idToken = null;
  return result;
}

/** Explicit transport dependency: never invoked by a cron, account-close or login. */
export async function revokeGoogleForErasure(
  token: string,
  transport: (url: string, init: RequestInit) => Promise<Response>,
): Promise<'REVOKED' | 'RETRY' | 'REVIEW'> {
  if (!token || token.length > 16000) return 'REVIEW';
  try {
    const response = await transport('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 200) return 'REVOKED';
    if (response.status === 429 || response.status >= 500) return 'RETRY';
    return 'REVIEW';
  } catch {
    // Never propagate provider errors, request bodies or tokens into logs.
    return 'RETRY';
  }
}
