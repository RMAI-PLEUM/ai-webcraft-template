export const MEDIA_TYPES = ['VIDEO', 'IMAGE', 'FILE'] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export const MEDIA_PURPOSES = ['MASTER', 'DELIVERY', 'PROTECTED_FILE'] as const;
export type MediaPurpose = (typeof MEDIA_PURPOSES)[number];

export type MediaLifecycleStatus =
  'ACTIVE' | 'ARCHIVED' | 'FAILED' | 'READY' | 'UNUSED' | 'UPLOADED' | 'UPLOADING' | 'VALIDATING';

export type UploadStatus =
  'ABORTED' | 'COMPLETED' | 'CREATED' | 'EXPIRED' | 'FAILED' | 'FINALIZING' | 'UPLOADING';

export interface UploadCleanupCandidate {
  expiresAt: string;
  lastActivityAt: string;
  status: UploadStatus;
}

export interface DeliveryMetadata {
  contentType: string;
  durationSeconds?: number | null;
  height?: number | null;
  mediaType: MediaType;
  sizeBytes: number;
  width?: number | null;
}

const finalUploadStatuses = new Set<UploadStatus>(['ABORTED', 'COMPLETED', 'EXPIRED']);

export function mediaObjectKey(
  mediaId: string,
  versionId: string,
  purpose: MediaPurpose,
  mediaType: MediaType,
): string {
  const leaf =
    purpose === 'MASTER'
      ? mediaType === 'VIDEO'
        ? 'source.mp4'
        : 'source.bin'
      : purpose === 'DELIVERY'
        ? mediaType === 'VIDEO'
          ? 'delivery.mp4'
          : 'delivery.bin'
        : 'resource.bin';
  return `media/${mediaId}/versions/${versionId}/${leaf}`;
}

export function uploadExpiresAt(now = Date.now(), lifetimeMinutes = 60): string {
  return new Date(now + lifetimeMinutes * 60_000).toISOString();
}

export function isUploadCleanupCandidate(
  session: UploadCleanupCandidate,
  now = Date.now(),
  inactivityMinutes = 30,
): boolean {
  if (finalUploadStatuses.has(session.status) || session.status === 'FINALIZING') return false;
  return (
    Date.parse(session.expiresAt) <= now &&
    Date.parse(session.lastActivityAt) <= now - inactivityMinutes * 60_000
  );
}

export function isMissingMultipartUploadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    code?: unknown;
    message?: unknown;
    name?: unknown;
    status?: unknown;
  };
  if (candidate.status === 404) return true;
  const identity = [candidate.code, candidate.name, candidate.message]
    .filter((value): value is string => typeof value === 'string')
    .join(' ');
  return /NoSuchUpload|multipart upload.+not found/i.test(identity);
}

export function validateDeliveryMetadata(metadata: DeliveryMetadata): string[] {
  const errors: string[] = [];
  if (metadata.sizeBytes <= 0) errors.push('NON_POSITIVE_SIZE');
  if (metadata.mediaType === 'VIDEO') {
    if (metadata.contentType !== 'video/mp4') errors.push('VIDEO_CONTENT_TYPE');
    if (!metadata.durationSeconds || metadata.durationSeconds <= 0) errors.push('VIDEO_DURATION');
    if (!metadata.width || metadata.width <= 0) errors.push('VIDEO_WIDTH');
    if (!metadata.height || metadata.height <= 0) errors.push('VIDEO_HEIGHT');
  }
  return errors;
}

export function oldDeliveryRetentionAt(now = Date.now()): string {
  return new Date(now + 30 * 24 * 60 * 60_000).toISOString();
}

export function masterQuarantineUntil(now = Date.now()): string {
  return new Date(now + 90 * 24 * 60 * 60_000).toISOString();
}

export function replacementStartTime(
  resumeCompatible: boolean,
  previousSeconds: number,
  nextDurationSeconds: number,
): number {
  if (!resumeCompatible) return 0;
  return Math.min(Math.max(0, previousSeconds), Math.max(0, nextDurationSeconds - 0.25));
}
