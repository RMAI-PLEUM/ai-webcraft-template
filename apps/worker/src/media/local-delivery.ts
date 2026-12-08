import type { Bindings } from '../types';

/**
 * Local development only. A presigned R2 URL needs real R2 API keys and points at Cloudflare,
 * where objects put with `wrangler r2 object put --local` do not exist. On the local worker a
 * playback or download grant therefore points at this route instead: the same kind of
 * short-lived bearer URL, signed with the local auth secret and served from the bound bucket.
 * The public demo (APP_ENV=demo) uses it too, so it needs no R2 API keys. Staging and
 * production answer 404 and keep using R2 presigned URLs.
 */
export const LOCAL_OBJECT_PATH = '/api/local-media/object';

export function localDeliveryEnabled(env: Pick<Bindings, 'APP_ENV'>): boolean {
  return env.APP_ENV === 'local' || env.APP_ENV === 'demo';
}

const encoder = new TextEncoder();

async function sign(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
  return [...signature].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function canonical(bucket: string, key: string, expires: string, filename: string): string {
  return ['local-object-v1', bucket, key, expires, filename].join('\n');
}

export async function localObjectUrl(
  env: Pick<Bindings, 'BETTER_AUTH_SECRET'>,
  input: { bucket: string; key: string; expiresInSeconds: number; filename?: string },
  now = Date.now(),
): Promise<string> {
  const expires = String(Math.floor(now / 1_000) + input.expiresInSeconds);
  const filename = input.filename ?? '';
  const params = new URLSearchParams({ bucket: input.bucket, key: input.key, expires });
  if (filename) params.set('filename', filename);
  params.set(
    'signature',
    await sign(env.BETTER_AUTH_SECRET, canonical(input.bucket, input.key, expires, filename)),
  );
  return `${LOCAL_OBJECT_PATH}?${params.toString()}`;
}

function timingSafeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1)
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

/** Checks the URL and returns the object it names, or null when it is invalid or expired. */
export async function verifyLocalObjectUrl(
  env: Pick<Bindings, 'BETTER_AUTH_SECRET'>,
  url: URL,
  now = Date.now(),
): Promise<{ bucket: string; key: string; filename: string } | null> {
  const bucket = url.searchParams.get('bucket') ?? '';
  const key = url.searchParams.get('key') ?? '';
  const expires = url.searchParams.get('expires') ?? '';
  const filename = url.searchParams.get('filename') ?? '';
  const signature = url.searchParams.get('signature') ?? '';
  if (!bucket || !key || !/^\d+$/.test(expires) || !signature) return null;
  if (Number(expires) * 1_000 < now) return null;
  const expected = await sign(env.BETTER_AUTH_SECRET, canonical(bucket, key, expires, filename));
  return timingSafeEqual(signature, expected) ? { bucket, key, filename } : null;
}

/** `bytes=start-end` → offset and length, or null for an absent or unusable header. */
export function parseByteRange(
  header: string | null,
  size: number,
): { offset: number; length: number } | null {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Math.min(Number(match[2]), size);
    return suffix > 0 ? { offset: size - suffix, length: suffix } : null;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= size || end < start) return null;
  return { offset: start, length: end - start + 1 };
}

export async function serveLocalObject(
  bucket: R2Bucket,
  key: string,
  filename: string,
  rangeHeader: string | null,
): Promise<Response> {
  const head = await bucket.head(key);
  if (!head) return new Response('Not found', { status: 404 });
  const range = parseByteRange(rangeHeader, head.size);
  const object = await bucket.get(key, range ? { range } : {});
  if (!object || !('body' in object)) return new Response('Not found', { status: 404 });
  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'Content-Type': head.httpMetadata?.contentType ?? 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
  });
  if (filename)
    headers.set(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
  if (range) {
    headers.set(
      'Content-Range',
      `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`,
    );
    headers.set('Content-Length', String(range.length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set('Content-Length', String(head.size));
  return new Response(object.body, { status: 200, headers });
}
