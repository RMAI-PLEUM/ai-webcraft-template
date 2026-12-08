import { AwsClient } from 'aws4fetch';

export type SignedR2Method = 'DELETE' | 'GET' | 'HEAD' | 'PUT';

export interface R2SigningCredentials {
  accessKeyId: string;
  accountId: string;
  secretAccessKey: string;
}

export interface PresignR2ObjectInput {
  bucket: string;
  contentType?: string;
  credentials: R2SigningCredentials;
  datetime?: string;
  expiresInSeconds: number;
  key: string;
  method: SignedR2Method;
  query?: Record<string, string>;
}

function encodedObjectKey(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function normalizeR2Etag(etag: string): string {
  const trimmed = etag.trim();
  return trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
}

export async function presignR2Object(input: PresignR2ObjectInput): Promise<string> {
  if (input.expiresInSeconds < 1 || input.expiresInSeconds > 604_800) {
    throw new RangeError('R2 presigned URL expiry must be between 1 second and 7 days');
  }

  const url = new URL(
    `https://${input.credentials.accountId}.r2.cloudflarestorage.com/${encodeURIComponent(input.bucket)}/${encodedObjectKey(input.key)}`,
  );
  for (const [name, value] of Object.entries(input.query ?? {})) {
    url.searchParams.set(name, value);
  }
  url.searchParams.set('X-Amz-Expires', String(input.expiresInSeconds));

  const client = new AwsClient({
    accessKeyId: input.credentials.accessKeyId,
    region: 'auto',
    secretAccessKey: input.credentials.secretAccessKey,
    service: 's3',
  });
  const request = await client.sign(url, {
    ...(input.contentType ? { headers: { 'Content-Type': input.contentType } } : {}),
    method: input.method,
    aws: {
      ...(input.contentType ? { allHeaders: true } : {}),
      ...(input.datetime ? { datetime: input.datetime } : {}),
      region: 'auto',
      service: 's3',
      signQuery: true,
    },
  });
  return request.url;
}
