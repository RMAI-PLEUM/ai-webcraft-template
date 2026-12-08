import { describe, expect, it } from 'vitest';

import { normalizeR2Etag, presignR2Object } from './signing';

const credentials = {
  accessKeyId: 'test-access-key',
  accountId: '0123456789abcdef0123456789abcdef',
  secretAccessKey: 'test-secret-key',
};

describe('presignR2Object', () => {
  it('signs one immutable object and keeps credentials out of headers', async () => {
    const signed = new URL(
      await presignR2Object({
        bucket: 'course-shop-staging-media-delivery',
        credentials,
        datetime: '20260919T010203Z',
        expiresInSeconds: 120,
        key: 'spikes/phase5a/delivery/video sample.mp4',
        method: 'GET',
      }),
    );

    expect(signed.hostname).toBe('0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com');
    expect(signed.pathname).toBe(
      '/course-shop-staging-media-delivery/spikes/phase5a/delivery/video%20sample.mp4',
    );
    expect(signed.searchParams.get('X-Amz-Expires')).toBe('120');
    expect(signed.searchParams.get('X-Amz-Credential')).toContain('test-access-key');
    expect(signed.searchParams.get('X-Amz-Signature')).toMatch(/^[a-f0-9]{64}$/);
  });

  it('binds multipart upload identity and part number into a PUT signature', async () => {
    const signed = new URL(
      await presignR2Object({
        bucket: 'course-shop-staging-media-master',
        contentType: 'video/mp4',
        credentials,
        datetime: '20260919T010203Z',
        expiresInSeconds: 900,
        key: 'spikes/phase5a/master/video.mp4',
        method: 'PUT',
        query: { partNumber: '3', uploadId: 'upload-123' },
      }),
    );

    expect(signed.searchParams.get('partNumber')).toBe('3');
    expect(signed.searchParams.get('uploadId')).toBe('upload-123');
    expect(signed.searchParams.get('X-Amz-SignedHeaders')).toContain('content-type');
  });

  it('rejects an expiry outside the R2 presigned URL boundary', async () => {
    await expect(
      presignR2Object({
        bucket: 'bucket',
        credentials,
        expiresInSeconds: 0,
        key: 'object',
        method: 'GET',
      }),
    ).rejects.toThrow(RangeError);
  });
});

describe('normalizeR2Etag', () => {
  it('removes the quotes returned by the S3 ETag response header', () => {
    expect(normalizeR2Etag('"abc123"')).toBe('abc123');
    expect(normalizeR2Etag('abc123')).toBe('abc123');
  });
});
