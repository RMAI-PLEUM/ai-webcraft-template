import { describe, expect, it } from 'vitest';

import {
  isMissingMultipartUploadError,
  isUploadCleanupCandidate,
  masterQuarantineUntil,
  mediaObjectKey,
  oldDeliveryRetentionAt,
  replacementStartTime,
  validateDeliveryMetadata,
} from './model';

describe('media domain model', () => {
  it('uses immutable opaque object paths without mutable labels', () => {
    expect(mediaObjectKey('media-1', 'version-2', 'MASTER', 'VIDEO')).toBe(
      'media/media-1/versions/version-2/source.mp4',
    );
    expect(mediaObjectKey('media-1', 'version-2', 'DELIVERY', 'VIDEO')).toBe(
      'media/media-1/versions/version-2/delivery.mp4',
    );
    expect(mediaObjectKey('media-1', 'version-2', 'PROTECTED_FILE', 'FILE')).toBe(
      'media/media-1/versions/version-2/resource.bin',
    );
  });

  it('does not expire active or finalizing uploads through a naive timer', () => {
    const now = Date.parse('2026-09-19T02:00:00.000Z');
    expect(
      isUploadCleanupCandidate(
        {
          expiresAt: '2026-09-19T01:00:00.000Z',
          lastActivityAt: '2026-09-19T01:45:00.000Z',
          status: 'UPLOADING',
        },
        now,
      ),
    ).toBe(false);
    expect(
      isUploadCleanupCandidate(
        {
          expiresAt: '2026-09-19T01:00:00.000Z',
          lastActivityAt: '2026-09-19T01:00:00.000Z',
          status: 'FINALIZING',
        },
        now,
      ),
    ).toBe(false);
    expect(
      isUploadCleanupCandidate(
        {
          expiresAt: '2026-09-19T01:00:00.000Z',
          lastActivityAt: '2026-09-19T01:00:00.000Z',
          status: 'UPLOADING',
        },
        now,
      ),
    ).toBe(true);
  });

  it('treats only an already-missing multipart upload as an idempotent abort', () => {
    expect(isMissingMultipartUploadError({ code: 'NoSuchUpload' })).toBe(true);
    expect(isMissingMultipartUploadError({ message: 'multipart upload was not found' })).toBe(true);
    expect(isMissingMultipartUploadError({ status: 404 })).toBe(true);
    expect(isMissingMultipartUploadError(new Error('R2 request timed out'))).toBe(false);
  });

  it('requires useful MP4 metadata before playback activation', () => {
    expect(
      validateDeliveryMetadata({
        contentType: 'video/mp4',
        durationSeconds: 574,
        height: 1080,
        mediaType: 'VIDEO',
        sizeBytes: 50_000_000,
        width: 1920,
      }),
    ).toEqual([]);
    expect(
      validateDeliveryMetadata({
        contentType: 'application/octet-stream',
        mediaType: 'VIDEO',
        sizeBytes: 0,
      }),
    ).toEqual([
      'NON_POSITIVE_SIZE',
      'VIDEO_CONTENT_TYPE',
      'VIDEO_DURATION',
      'VIDEO_WIDTH',
      'VIDEO_HEIGHT',
    ]);
  });

  it('makes replacement resume compatibility explicit', () => {
    expect(replacementStartTime(false, 300, 600)).toBe(0);
    expect(replacementStartTime(true, 300, 600)).toBe(300);
    expect(replacementStartTime(true, 900, 600)).toBe(599.75);
  });

  it('locks 30-day delivery retention and 90-day master quarantine', () => {
    const now = Date.parse('2026-09-19T00:00:00.000Z');
    expect(oldDeliveryRetentionAt(now)).toBe('2026-10-19T00:00:00.000Z');
    expect(masterQuarantineUntil(now)).toBe('2026-12-18T00:00:00.000Z');
  });
});
