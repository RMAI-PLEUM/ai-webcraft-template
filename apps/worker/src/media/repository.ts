import type {
  MediaDetailResponse,
  MediaLibraryItem,
  MediaObjectSummary,
  MediaOperationalMetrics,
  MediaPurpose,
  MediaStatus,
  MediaType,
  MediaVersionSummary,
} from '@lms/contracts';

import { AppError } from '../errors';
import {
  isUploadCleanupCandidate,
  masterQuarantineUntil,
  mediaObjectKey,
  oldDeliveryRetentionAt,
  uploadExpiresAt,
  type UploadStatus,
} from './model';

interface AuditInput {
  actorUserId: string | null;
  eventType:
    | 'DELIVERY_VERSION_ACTIVATED'
    | 'LESSON_MEDIA_ATTACHED'
    | 'MASTER_DELETED'
    | 'MASTER_DELETION_CANCELLED'
    | 'MASTER_DELETION_QUARANTINED'
    | 'MEDIA_ARCHIVED'
    | 'MEDIA_CREATED'
    | 'MEDIA_VERSION_CREATED'
    | 'PROTECTED_FILE_ATTACHED'
    | 'UPLOAD_ABORTED'
    | 'UPLOAD_COMPLETED'
    | 'UPLOAD_CREATED'
    | 'UPLOAD_EXPIRED';
  mediaId?: string | null;
  mediaObjectId?: string | null;
  mediaVersionId?: string | null;
  metadata?: Record<string, unknown>;
  reason?: string | null;
  requestId?: string | null;
  uploadSessionId?: string | null;
}

interface MediaRow {
  active_version_id: string | null;
  created_at: string;
  display_name: string;
  id: string;
  media_type: MediaType;
  original_filename: string | null;
  reference_count: number;
  status: MediaStatus;
  updated_at: string;
  version_count: number;
}

interface VersionRow {
  audio_codec: string | null;
  created_at: string;
  duration_seconds: number | null;
  height: number | null;
  id: string;
  resume_compatible: number;
  status: MediaStatus;
  version_number: number;
  video_codec: string | null;
  width: number | null;
}

interface ObjectRow {
  content_type: string;
  id: string;
  purpose: MediaPurpose;
  size_bytes: number | null;
  status: MediaObjectSummary['status'];
}

export interface MediaObjectLocator {
  bucket: string;
  contentType: string;
  id: string;
  key: string;
  mediaId: string;
  mediaType: MediaType;
  purpose: MediaPurpose;
  versionId: string;
}

export interface UploadSessionRecord extends MediaObjectLocator {
  createdByUserId: string;
  expectedSizeBytes: number | null;
  expiresAt: string;
  lastActivityAt: string;
  providerUploadId: string | null;
  status: UploadStatus;
  uploadType: 'DIRECT' | 'MULTIPART';
  uploadSessionId: string;
}

export interface MediaObjectSpec {
  bucket: string;
  contentType: string;
  purpose: MediaPurpose;
}

export interface CreateMediaVersionInput {
  actorUserId: string;
  displayName?: string;
  mediaId?: string;
  mediaType?: MediaType;
  objects: MediaObjectSpec[];
  originalFilename?: string | null;
  requestId: string;
  resumeCompatible: boolean;
}

export interface CompletedUploadMetadata {
  audioCodec?: string | null;
  checksumSha256?: string | null;
  durationSeconds?: number | null;
  etag?: string | null;
  height?: number | null;
  sizeBytes: number;
  videoCodec?: string | null;
  width?: number | null;
}

function mediaItem(row: MediaRow): MediaLibraryItem {
  return {
    activeVersionId: row.active_version_id,
    createdAt: row.created_at,
    displayName: row.display_name,
    id: row.id,
    mediaType: row.media_type,
    originalFilename: row.original_filename,
    referenceCount: row.reference_count,
    status: row.status,
    updatedAt: row.updated_at,
    versionCount: row.version_count,
  };
}

function auditStatement(database: D1Database, input: AuditInput): D1PreparedStatement {
  return database
    .prepare(
      `INSERT INTO media_audit_event
       (id, actor_user_id, media_id, media_version_id, media_object_id, upload_session_id,
        event_type, reason, metadata_json, request_id, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      input.actorUserId,
      input.mediaId ?? null,
      input.mediaVersionId ?? null,
      input.mediaObjectId ?? null,
      input.uploadSessionId ?? null,
      input.eventType,
      input.reason ?? null,
      JSON.stringify(input.metadata ?? {}),
      input.requestId ?? null,
      new Date().toISOString(),
    );
}

function metricStatement(
  database: D1Database,
  metricName:
    | 'ORPHAN_ABORTED'
    | 'PLAYBACK_AUTHORIZED'
    | 'PROTECTED_FILE_DOWNLOADED'
    | 'UPLOAD_ATTEMPT'
    | 'UPLOAD_COMPLETED'
    | 'UPLOAD_FAILED',
  bytes = 0,
): D1PreparedStatement {
  const now = new Date();
  return database
    .prepare(
      `INSERT INTO media_operational_metric_daily
       (metric_date, metric_name, count, bytes, updated_at)
       VALUES (?, ?, 1, ?, ?)
       ON CONFLICT(metric_date, metric_name) DO UPDATE SET
         count = count + 1, bytes = bytes + excluded.bytes, updated_at = excluded.updated_at`,
    )
    .bind(now.toISOString().slice(0, 10), metricName, bytes, now.toISOString());
}

export async function recordMediaMetric(
  database: D1Database,
  metricName: Parameters<typeof metricStatement>[1],
  bytes = 0,
): Promise<void> {
  await metricStatement(database, metricName, bytes).run();
}

const mediaSelect = `
  SELECT m.id, m.media_type, m.status, m.active_version_id, m.display_name,
         m.original_filename, m.created_at, m.updated_at,
         (SELECT COUNT(*) FROM media_version mv WHERE mv.media_id = m.id) AS version_count,
         ((SELECT COUNT(*) FROM lesson l WHERE l.video_media_id = m.id AND l.status != 'ARCHIVED') +
          (SELECT COUNT(*) FROM lesson l, json_each(l.content_json) block
           WHERE l.status != 'ARCHIVED' AND json_extract(block.value, '$.type') = 'image'
             AND json_extract(block.value, '$.mediaId') = m.id) +
          (SELECT COUNT(*) FROM course_publication_lesson l
           JOIN course c ON c.published_publication_id = l.publication_id, json_each(l.content_json) block
           WHERE c.status != 'ARCHIVED' AND json_extract(block.value, '$.type') = 'image'
             AND json_extract(block.value, '$.mediaId') = m.id) +
          (SELECT COUNT(*) FROM course c WHERE c.thumbnail_media_id = m.id AND c.status != 'ARCHIVED') +
          (SELECT COUNT(*) FROM course_publication cp
           JOIN course c ON c.published_publication_id = cp.id
           WHERE c.status != 'ARCHIVED' AND cp.thumbnail_media_id = m.id) +
          (SELECT COUNT(*) FROM course_media_resource cmr
           WHERE cmr.media_id = m.id AND cmr.status = 'ACTIVE')) AS reference_count
  FROM media m`;

export async function listMedia(
  database: D1Database,
  status?: MediaStatus,
): Promise<MediaLibraryItem[]> {
  const query = status
    ? database.prepare(`${mediaSelect} WHERE m.status = ? ORDER BY m.updated_at DESC`).bind(status)
    : database.prepare(`${mediaSelect} ORDER BY m.updated_at DESC`);
  const result = await query.all<MediaRow>();
  return result.results.map(mediaItem);
}

export async function getMediaDetail(
  database: D1Database,
  mediaId: string,
): Promise<MediaDetailResponse> {
  const row = await database
    .prepare(`${mediaSelect} WHERE m.id = ?`)
    .bind(mediaId)
    .first<MediaRow>();
  if (!row) throw new AppError('MEDIA_NOT_FOUND', 'Media not found', 404, 'validation');
  const [versionsResult, objectsResult] = await Promise.all([
    database
      .prepare(
        `SELECT id, version_number, status, resume_compatible, duration_seconds, width, height,
                video_codec, audio_codec, created_at
         FROM media_version WHERE media_id = ? ORDER BY version_number DESC`,
      )
      .bind(mediaId)
      .all<VersionRow>(),
    database
      .prepare(
        `SELECT mo.id, mo.media_version_id, mo.purpose, mo.content_type, mo.size_bytes, mo.status
         FROM media_object mo JOIN media_version mv ON mv.id = mo.media_version_id
         WHERE mv.media_id = ? ORDER BY mv.version_number DESC, mo.purpose`,
      )
      .bind(mediaId)
      .all<ObjectRow & { media_version_id: string }>(),
  ]);
  const versions: MediaVersionSummary[] = versionsResult.results.map((version) => ({
    audioCodec: version.audio_codec,
    createdAt: version.created_at,
    durationSeconds: version.duration_seconds,
    height: version.height,
    id: version.id,
    objects: objectsResult.results
      .filter((object) => object.media_version_id === version.id)
      .map((object) => ({
        contentType: object.content_type,
        id: object.id,
        purpose: object.purpose,
        sizeBytes: object.size_bytes,
        status: object.status,
      })),
    resumeCompatible: version.resume_compatible === 1,
    status: version.status,
    versionNumber: version.version_number,
    videoCodec: version.video_codec,
    width: version.width,
  }));
  return { item: mediaItem(row), versions };
}

export async function createMediaVersion(
  database: D1Database,
  input: CreateMediaVersionInput,
): Promise<{
  mediaId: string;
  objects: MediaObjectLocator[];
  versionId: string;
  versionNumber: number;
}> {
  const now = new Date().toISOString();
  const mediaId = input.mediaId ?? crypto.randomUUID();
  let mediaType = input.mediaType;
  let versionNumber = 1;
  const statements: D1PreparedStatement[] = [];

  if (input.mediaId) {
    const current = await database
      .prepare('SELECT media_type, status FROM media WHERE id = ?')
      .bind(mediaId)
      .first<{ media_type: MediaType; status: MediaStatus }>();
    if (!current) throw new AppError('MEDIA_NOT_FOUND', 'Media not found', 404, 'validation');
    if (current.status === 'ARCHIVED') {
      throw new AppError(
        'MEDIA_ARCHIVED',
        'Archived media cannot receive a version',
        409,
        'invariant',
      );
    }
    mediaType = current.media_type;
    const next = await database
      .prepare(
        'SELECT COALESCE(MAX(version_number), 0) + 1 AS next FROM media_version WHERE media_id = ?',
      )
      .bind(mediaId)
      .first<{ next: number }>();
    versionNumber = next?.next ?? 1;
  } else {
    if (!mediaType || !input.displayName) {
      throw new AppError(
        'MEDIA_CREATE_INVALID',
        'Media type and display name are required',
        400,
        'validation',
      );
    }
    statements.push(
      database
        .prepare(
          `INSERT INTO media
           (id, media_type, provider, status, display_name, original_filename, created_by_user_id,
            created_at, updated_at)
           VALUES (?, ?, 'R2', 'UPLOADING', ?, ?, ?, ?, ?)`,
        )
        .bind(
          mediaId,
          mediaType,
          input.displayName,
          input.originalFilename ?? null,
          input.actorUserId,
          now,
          now,
        ),
      auditStatement(database, {
        actorUserId: input.actorUserId,
        eventType: 'MEDIA_CREATED',
        mediaId,
        requestId: input.requestId,
      }),
    );
  }

  if (!mediaType)
    throw new AppError('MEDIA_TYPE_MISSING', 'Media type is missing', 500, 'invariant');
  const purposes = new Set(input.objects.map((object) => object.purpose));
  if (purposes.size !== input.objects.length) {
    throw new AppError(
      'MEDIA_PURPOSE_DUPLICATE',
      'Each object purpose may appear once',
      400,
      'validation',
    );
  }
  if (mediaType === 'VIDEO' && (!purposes.has('MASTER') || !purposes.has('DELIVERY'))) {
    throw new AppError(
      'VIDEO_OBJECTS_REQUIRED',
      'Video versions require separate Master and Delivery objects',
      400,
      'validation',
    );
  }
  if (mediaType === 'FILE' && !purposes.has('PROTECTED_FILE')) {
    throw new AppError(
      'FILE_OBJECT_REQUIRED',
      'File versions require a protected file object',
      400,
      'validation',
    );
  }

  const versionId = crypto.randomUUID();
  statements.push(
    database
      .prepare(
        `INSERT INTO media_version
         (id, media_id, version_number, provider, status, resume_compatible, created_by_user_id,
          created_at)
         VALUES (?, ?, ?, 'R2', 'UPLOADING', ?, ?, ?)`,
      )
      .bind(
        versionId,
        mediaId,
        versionNumber,
        input.resumeCompatible ? 1 : 0,
        input.actorUserId,
        now,
      ),
    auditStatement(database, {
      actorUserId: input.actorUserId,
      eventType: 'MEDIA_VERSION_CREATED',
      mediaId,
      mediaVersionId: versionId,
      metadata: { resumeCompatible: input.resumeCompatible, versionNumber },
      requestId: input.requestId,
    }),
  );

  const objects = input.objects.map((object): MediaObjectLocator => ({
    bucket: object.bucket,
    contentType: object.contentType,
    id: crypto.randomUUID(),
    key: mediaObjectKey(mediaId, versionId, object.purpose, mediaType),
    mediaId,
    mediaType,
    purpose: object.purpose,
    versionId,
  }));
  for (const object of objects) {
    statements.push(
      database
        .prepare(
          `INSERT INTO media_object
           (id, media_version_id, purpose, provider, storage_bucket, object_key, content_type,
            status, created_at, updated_at)
           VALUES (?, ?, ?, 'R2', ?, ?, ?, 'UPLOADING', ?, ?)`,
        )
        .bind(
          object.id,
          versionId,
          object.purpose,
          object.bucket,
          object.key,
          object.contentType,
          now,
          now,
        ),
    );
  }
  await database.batch(statements);
  return { mediaId, objects, versionId, versionNumber };
}

export async function createUploadSession(
  database: D1Database,
  input: {
    actorUserId: string;
    expectedSizeBytes: number | null;
    mediaObjectId: string;
    providerUploadId: string | null;
    requestId: string;
    uploadType: 'DIRECT' | 'MULTIPART';
  },
): Promise<UploadSessionRecord> {
  const object = await findObject(database, input.mediaObjectId);
  const active = await database
    .prepare(
      `SELECT id FROM media_upload_session
       WHERE media_object_id = ? AND status IN ('CREATED', 'UPLOADING', 'FINALIZING')`,
    )
    .bind(object.id)
    .first();
  if (active) {
    throw new AppError(
      'UPLOAD_ALREADY_ACTIVE',
      'An upload is already active for this object',
      409,
      'invariant',
    );
  }
  const uploadSessionId = crypto.randomUUID();
  const now = new Date().toISOString();
  const expiresAt = uploadExpiresAt();
  await database.batch([
    database
      .prepare(
        `INSERT INTO media_upload_session
         (id, media_id, media_version_id, media_object_id, upload_type, purpose,
          provider_upload_id, status, expected_content_type, expected_size_bytes,
          created_by_user_id, expires_at, last_activity_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'CREATED', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        uploadSessionId,
        object.mediaId,
        object.versionId,
        object.id,
        input.uploadType,
        object.purpose,
        input.providerUploadId,
        object.contentType,
        input.expectedSizeBytes,
        input.actorUserId,
        expiresAt,
        now,
        now,
      ),
    auditStatement(database, {
      actorUserId: input.actorUserId,
      eventType: 'UPLOAD_CREATED',
      mediaId: object.mediaId,
      mediaObjectId: object.id,
      mediaVersionId: object.versionId,
      metadata: { uploadType: input.uploadType },
      requestId: input.requestId,
      uploadSessionId,
    }),
    metricStatement(database, 'UPLOAD_ATTEMPT'),
  ]);
  return {
    ...object,
    createdByUserId: input.actorUserId,
    expectedSizeBytes: input.expectedSizeBytes,
    expiresAt,
    lastActivityAt: now,
    providerUploadId: input.providerUploadId,
    status: 'CREATED',
    uploadSessionId,
    uploadType: input.uploadType,
  };
}

async function findObject(database: D1Database, objectId: string): Promise<MediaObjectLocator> {
  const row = await database
    .prepare(
      `SELECT mo.id, mo.storage_bucket, mo.object_key, mo.content_type, mo.purpose,
              mv.id AS version_id, m.id AS media_id, m.media_type
       FROM media_object mo
       JOIN media_version mv ON mv.id = mo.media_version_id
       JOIN media m ON m.id = mv.media_id
       WHERE mo.id = ? AND mo.status = 'UPLOADING'`,
    )
    .bind(objectId)
    .first<{
      content_type: string;
      id: string;
      media_id: string;
      media_type: MediaType;
      object_key: string;
      purpose: MediaPurpose;
      storage_bucket: string;
      version_id: string;
    }>();
  if (!row)
    throw new AppError(
      'MEDIA_OBJECT_NOT_UPLOADABLE',
      'Media object is not uploadable',
      409,
      'invariant',
    );
  return {
    bucket: row.storage_bucket,
    contentType: row.content_type,
    id: row.id,
    key: row.object_key,
    mediaId: row.media_id,
    mediaType: row.media_type,
    purpose: row.purpose,
    versionId: row.version_id,
  };
}

export async function getUploadSession(
  database: D1Database,
  uploadSessionId: string,
  actorUserId?: string,
): Promise<UploadSessionRecord> {
  const row = await database
    .prepare(
      `SELECT s.id, s.media_id, s.media_version_id, s.media_object_id, s.upload_type,
              s.purpose, s.provider_upload_id, s.status, s.expected_size_bytes,
              s.created_by_user_id, s.expires_at, s.last_activity_at,
              mo.storage_bucket, mo.object_key, mo.content_type, m.media_type
       FROM media_upload_session s
       JOIN media_object mo ON mo.id = s.media_object_id
       JOIN media m ON m.id = s.media_id
       WHERE s.id = ?`,
    )
    .bind(uploadSessionId)
    .first<{
      content_type: string;
      created_by_user_id: string;
      expected_size_bytes: number | null;
      expires_at: string;
      id: string;
      last_activity_at: string;
      media_id: string;
      media_object_id: string;
      media_type: MediaType;
      media_version_id: string;
      object_key: string;
      provider_upload_id: string | null;
      purpose: MediaPurpose;
      status: UploadStatus;
      storage_bucket: string;
      upload_type: 'DIRECT' | 'MULTIPART';
    }>();
  if (!row || (actorUserId && row.created_by_user_id !== actorUserId)) {
    throw new AppError('UPLOAD_SESSION_NOT_FOUND', 'Upload session not found', 404, 'validation');
  }
  return {
    bucket: row.storage_bucket,
    contentType: row.content_type,
    createdByUserId: row.created_by_user_id,
    expectedSizeBytes: row.expected_size_bytes,
    expiresAt: row.expires_at,
    id: row.media_object_id,
    key: row.object_key,
    lastActivityAt: row.last_activity_at,
    mediaId: row.media_id,
    mediaType: row.media_type,
    providerUploadId: row.provider_upload_id,
    purpose: row.purpose,
    status: row.status,
    uploadSessionId: row.id,
    uploadType: row.upload_type,
    versionId: row.media_version_id,
  };
}

export async function touchUploadSession(
  database: D1Database,
  uploadSessionId: string,
  actorUserId: string,
): Promise<void> {
  const now = new Date().toISOString();
  const result = await database
    .prepare(
      `UPDATE media_upload_session
       SET status = 'UPLOADING', last_activity_at = ?, expires_at = ?
       WHERE id = ? AND created_by_user_id = ? AND status IN ('CREATED', 'UPLOADING')`,
    )
    .bind(now, uploadExpiresAt(), uploadSessionId, actorUserId)
    .run();
  if (!result.meta.changes) {
    throw new AppError('UPLOAD_SESSION_INACTIVE', 'Upload session is not active', 409, 'invariant');
  }
}

export async function beginUploadFinalization(
  database: D1Database,
  uploadSessionId: string,
  actorUserId: string,
): Promise<UploadSessionRecord> {
  const session = await getUploadSession(database, uploadSessionId, actorUserId);
  if (!['CREATED', 'UPLOADING'].includes(session.status)) {
    throw new AppError(
      'UPLOAD_SESSION_INACTIVE',
      'Upload session cannot be finalized',
      409,
      'invariant',
    );
  }
  const result = await database
    .prepare(
      `UPDATE media_upload_session SET status = 'FINALIZING', last_activity_at = ?
       WHERE id = ? AND status IN ('CREATED', 'UPLOADING')`,
    )
    .bind(new Date().toISOString(), uploadSessionId)
    .run();
  if (!result.meta.changes) {
    throw new AppError(
      'UPLOAD_FINALIZE_CONFLICT',
      'Upload session changed before finalization',
      409,
      'invariant',
    );
  }
  return { ...session, status: 'FINALIZING' };
}

export async function completeUploadSession(
  database: D1Database,
  session: UploadSessionRecord,
  metadata: CompletedUploadMetadata,
  parts: Array<{ etag: string; partNumber: number; sizeBytes?: number | undefined }> = [],
  requestId?: string,
): Promise<void> {
  if (session.expectedSizeBytes !== null && session.expectedSizeBytes !== metadata.sizeBytes) {
    throw new AppError(
      'UPLOAD_SIZE_MISMATCH',
      'Uploaded object size does not match the expected size',
      409,
      'invariant',
    );
  }
  const now = new Date().toISOString();
  const statements = parts.map((part) =>
    database
      .prepare(
        `INSERT INTO media_upload_part
         (upload_session_id, part_number, etag, size_bytes, recorded_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(upload_session_id, part_number) DO UPDATE SET
           etag = excluded.etag, size_bytes = excluded.size_bytes, recorded_at = excluded.recorded_at`,
      )
      .bind(session.uploadSessionId, part.partNumber, part.etag, part.sizeBytes ?? null, now),
  );
  statements.push(
    database
      .prepare(
        `UPDATE media_upload_session
         SET status = 'COMPLETED', completed_at = ?, last_activity_at = ?
         WHERE id = ? AND status = 'FINALIZING'`,
      )
      .bind(now, now, session.uploadSessionId),
    database
      .prepare(
        `UPDATE media_object
         SET status = 'READY', size_bytes = ?, checksum_sha256 = ?, etag = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        metadata.sizeBytes,
        metadata.checksumSha256 ?? null,
        metadata.etag ?? null,
        now,
        session.id,
      ),
    database
      .prepare(
        `UPDATE media_version SET
           status = CASE
             WHEN NOT EXISTS (
               SELECT 1 FROM media_object pending
               WHERE pending.media_version_id = media_version.id AND pending.status != 'READY'
             ) THEN 'READY'
             WHEN ? = 'MASTER' THEN 'UPLOADED'
             ELSE status
           END,
           duration_seconds = COALESCE(?, duration_seconds), width = COALESCE(?, width),
           height = COALESCE(?, height), video_codec = COALESCE(?, video_codec),
           audio_codec = COALESCE(?, audio_codec),
           ready_at = CASE
             WHEN NOT EXISTS (
               SELECT 1 FROM media_object pending
               WHERE pending.media_version_id = media_version.id AND pending.status != 'READY'
             ) THEN ?
             ELSE ready_at
           END
         WHERE id = ?`,
      )
      .bind(
        session.purpose,
        metadata.durationSeconds ?? null,
        metadata.width ?? null,
        metadata.height ?? null,
        metadata.videoCodec ?? null,
        metadata.audioCodec ?? null,
        now,
        session.versionId,
      ),
    database
      .prepare(
        `UPDATE media SET
           status = CASE
             WHEN active_version_id IS NOT NULL THEN status
             WHEN EXISTS (
               SELECT 1 FROM media_version ready
               WHERE ready.media_id = media.id AND ready.status = 'READY'
             ) THEN 'READY'
             ELSE 'UPLOADED'
           END,
           updated_at = ? WHERE id = ?`,
      )
      .bind(now, session.mediaId),
    auditStatement(database, {
      actorUserId: session.createdByUserId,
      eventType: 'UPLOAD_COMPLETED',
      mediaId: session.mediaId,
      mediaObjectId: session.id,
      mediaVersionId: session.versionId,
      metadata: { bytes: metadata.sizeBytes, purpose: session.purpose },
      requestId: requestId ?? null,
      uploadSessionId: session.uploadSessionId,
    }),
    metricStatement(database, 'UPLOAD_COMPLETED', metadata.sizeBytes),
  );
  await database.batch(statements);
}

export async function abortUploadSession(
  database: D1Database,
  session: UploadSessionRecord,
  actorUserId: string | null,
  requestId: string | null,
  eventType: 'UPLOAD_ABORTED' | 'UPLOAD_EXPIRED' = 'UPLOAD_ABORTED',
): Promise<void> {
  const status = eventType === 'UPLOAD_EXPIRED' ? 'EXPIRED' : 'ABORTED';
  const now = new Date().toISOString();
  const result = await database
    .prepare(
      `UPDATE media_upload_session
       SET status = ?, aborted_at = ?, last_activity_at = ?
       WHERE id = ? AND status IN ('CREATED', 'UPLOADING', 'FAILED')`,
    )
    .bind(status, now, now, session.uploadSessionId)
    .run();
  if (!result.meta.changes) return;
  await database.batch([
    database
      .prepare("UPDATE media_object SET status = 'FAILED', updated_at = ? WHERE id = ?")
      .bind(now, session.id),
    auditStatement(database, {
      actorUserId,
      eventType,
      mediaId: session.mediaId,
      mediaObjectId: session.id,
      mediaVersionId: session.versionId,
      requestId,
      uploadSessionId: session.uploadSessionId,
    }),
    metricStatement(database, eventType === 'UPLOAD_EXPIRED' ? 'ORPHAN_ABORTED' : 'UPLOAD_FAILED'),
  ]);
}

export async function markUploadFailed(
  database: D1Database,
  session: UploadSessionRecord,
  failureCode: string,
): Promise<void> {
  const now = new Date().toISOString();
  await database.batch([
    database
      .prepare(
        `UPDATE media_upload_session
         SET status = 'FAILED', failure_code = ?, last_activity_at = ?
         WHERE id = ? AND status = 'FINALIZING'`,
      )
      .bind(failureCode, now, session.uploadSessionId),
    database
      .prepare("UPDATE media_object SET status = 'FAILED', updated_at = ? WHERE id = ?")
      .bind(now, session.id),
    metricStatement(database, 'UPLOAD_FAILED'),
  ]);
}

export async function listStaleUploadSessions(
  database: D1Database,
  now = Date.now(),
): Promise<UploadSessionRecord[]> {
  const result = await database
    .prepare(
      `SELECT s.id FROM media_upload_session s
       WHERE s.upload_type = 'MULTIPART'
         AND s.status IN ('CREATED', 'UPLOADING', 'FAILED')
         AND s.expires_at <= ?
       ORDER BY s.expires_at LIMIT 100`,
    )
    .bind(new Date(now).toISOString())
    .all<{ id: string }>();
  const sessions = await Promise.all(
    result.results.map((row) => getUploadSession(database, row.id)),
  );
  return sessions.filter((session) =>
    isUploadCleanupCandidate(
      {
        expiresAt: session.expiresAt,
        lastActivityAt: session.lastActivityAt,
        status: session.status,
      },
      now,
    ),
  );
}

export async function activateMediaVersion(
  database: D1Database,
  mediaId: string,
  versionId: string,
  actorUserId: string,
  requestId: string,
  reason: string,
): Promise<void> {
  const media = await database
    .prepare('SELECT active_version_id, media_type, status FROM media WHERE id = ?')
    .bind(mediaId)
    .first<{ active_version_id: string | null; media_type: MediaType; status: MediaStatus }>();
  if (!media) throw new AppError('MEDIA_NOT_FOUND', 'Media not found', 404, 'validation');
  if (media.status === 'ARCHIVED') {
    throw new AppError('MEDIA_ARCHIVED', 'Archived media cannot be activated', 409, 'invariant');
  }
  const purpose = media.media_type === 'FILE' ? 'PROTECTED_FILE' : 'DELIVERY';
  const playable = await database
    .prepare(
      `SELECT mo.id FROM media_version mv
       JOIN media_object mo ON mo.media_version_id = mv.id
       WHERE mv.id = ? AND mv.media_id = ? AND mv.status = 'READY'
         AND mo.purpose = ? AND mo.status = 'READY'
         AND NOT EXISTS (
           SELECT 1 FROM media_object pending
           WHERE pending.media_version_id = mv.id AND pending.status != 'READY'
         )`,
    )
    .bind(versionId, mediaId, purpose)
    .first<{ id: string }>();
  if (!playable) {
    throw new AppError(
      'MEDIA_VERSION_NOT_READY',
      'Media version is not ready to activate',
      409,
      'invariant',
    );
  }
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  if (media.active_version_id && media.active_version_id !== versionId) {
    statements.push(
      database
        .prepare("UPDATE media_version SET status = 'UNUSED' WHERE id = ? AND status = 'ACTIVE'")
        .bind(media.active_version_id),
      database
        .prepare(
          `UPDATE media_object SET status = 'UNUSED', retention_eligible_at = ?, updated_at = ?
           WHERE media_version_id = ? AND purpose IN ('DELIVERY', 'PROTECTED_FILE')
             AND status = 'ACTIVE'`,
        )
        .bind(oldDeliveryRetentionAt(), now, media.active_version_id),
    );
  }
  statements.push(
    database
      .prepare("UPDATE media_version SET status = 'ACTIVE', activated_at = ? WHERE id = ?")
      .bind(now, versionId),
    database
      .prepare(
        `UPDATE media_object SET status = 'ACTIVE', retention_eligible_at = NULL, updated_at = ?
         WHERE media_version_id = ? AND purpose = ?`,
      )
      .bind(now, versionId, purpose),
    database
      .prepare(
        "UPDATE media SET status = 'ACTIVE', active_version_id = ?, updated_at = ? WHERE id = ?",
      )
      .bind(versionId, now, mediaId),
    auditStatement(database, {
      actorUserId,
      eventType: 'DELIVERY_VERSION_ACTIVATED',
      mediaId,
      mediaVersionId: versionId,
      metadata: { previousVersionId: media.active_version_id },
      reason,
      requestId,
    }),
  );
  await database.batch(statements);
}

export async function archiveMedia(
  database: D1Database,
  input: { actorUserId: string; mediaId: string; reason: string; requestId: string },
): Promise<void> {
  const references = await database
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM lesson WHERE video_media_id = ? AND status != 'ARCHIVED') +
        (SELECT COUNT(*) FROM lesson l, json_each(l.content_json) block
         WHERE l.status != 'ARCHIVED' AND json_extract(block.value, '$.type') = 'image'
           AND json_extract(block.value, '$.mediaId') = ?) +
        (SELECT COUNT(*) FROM course_publication_lesson l
         JOIN course c ON c.published_publication_id = l.publication_id, json_each(l.content_json) block
         WHERE c.status != 'ARCHIVED' AND json_extract(block.value, '$.type') = 'image'
           AND json_extract(block.value, '$.mediaId') = ?) +
        (SELECT COUNT(*) FROM course WHERE thumbnail_media_id = ? AND status != 'ARCHIVED') +
        (SELECT COUNT(*) FROM course_publication cp
         JOIN course c ON c.published_publication_id = cp.id
         WHERE c.status != 'ARCHIVED' AND cp.thumbnail_media_id = ?) +
        (SELECT COUNT(*) FROM course_media_resource WHERE media_id = ? AND status = 'ACTIVE') AS count`,
    )
    .bind(input.mediaId, input.mediaId, input.mediaId, input.mediaId, input.mediaId, input.mediaId)
    .first<{ count: number }>();
  if ((references?.count ?? 0) > 0) {
    throw new AppError(
      'MEDIA_STILL_REFERENCED',
      'Remove active Media references before archiving',
      409,
      'invariant',
    );
  }
  const now = new Date().toISOString();
  const result = await database
    .prepare(
      `UPDATE media SET status = 'ARCHIVED', archived_at = ?, updated_at = ?
       WHERE id = ? AND status != 'ARCHIVED'`,
    )
    .bind(now, now, input.mediaId)
    .run();
  if (!result.meta.changes) {
    throw new AppError('MEDIA_NOT_FOUND', 'Active media not found', 404, 'validation');
  }
  await database.batch([
    database
      .prepare("UPDATE media_version SET status = 'ARCHIVED', archived_at = ? WHERE media_id = ?")
      .bind(now, input.mediaId),
    database
      .prepare(
        `UPDATE media_object SET status = 'UNUSED', retention_eligible_at = ?, updated_at = ?
         WHERE media_version_id IN (SELECT id FROM media_version WHERE media_id = ?)
           AND purpose IN ('DELIVERY', 'PROTECTED_FILE') AND status = 'ACTIVE'`,
      )
      .bind(oldDeliveryRetentionAt(), now, input.mediaId),
    auditStatement(database, {
      actorUserId: input.actorUserId,
      eventType: 'MEDIA_ARCHIVED',
      mediaId: input.mediaId,
      reason: input.reason,
      requestId: input.requestId,
    }),
  ]);
}

export async function attachMediaToLesson(
  database: D1Database,
  input: {
    actorUserId: string;
    courseId: string;
    lessonId: string;
    mediaId: string;
    reason: string;
    requestId: string;
  },
): Promise<void> {
  const media = await database
    .prepare("SELECT id FROM media WHERE id = ? AND media_type = 'VIDEO' AND status = 'ACTIVE'")
    .bind(input.mediaId)
    .first();
  if (!media) {
    throw new AppError(
      'VIDEO_MEDIA_NOT_ACTIVE',
      'Choose an active video from the Media Library',
      409,
      'invariant',
    );
  }
  const result = await database
    .prepare(
      `UPDATE lesson SET video_media_id = ?, updated_at = ?
       WHERE id = ? AND course_id = ? AND status != 'ARCHIVED'`,
    )
    .bind(input.mediaId, new Date().toISOString(), input.lessonId, input.courseId)
    .run();
  if (!result.meta.changes) {
    throw new AppError('LESSON_NOT_FOUND', 'Lesson not found', 404, 'validation');
  }
  await auditStatement(database, {
    actorUserId: input.actorUserId,
    eventType: 'LESSON_MEDIA_ATTACHED',
    mediaId: input.mediaId,
    metadata: { courseId: input.courseId, lessonId: input.lessonId },
    reason: input.reason,
    requestId: input.requestId,
  }).run();
}

export async function attachProtectedFile(
  database: D1Database,
  input: {
    actorUserId: string;
    courseId: string;
    displayName: string;
    mediaId: string;
    requestId: string;
  },
): Promise<string> {
  const media = await database
    .prepare("SELECT id FROM media WHERE id = ? AND media_type = 'FILE' AND status = 'ACTIVE'")
    .bind(input.mediaId)
    .first();
  if (!media) {
    throw new AppError(
      'FILE_MEDIA_NOT_ACTIVE',
      'Choose an active file from the Media Library',
      409,
      'invariant',
    );
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await database.batch([
    database
      .prepare(
        `INSERT INTO course_media_resource
         (id, course_id, media_id, display_name, status, created_by_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?)
         ON CONFLICT(course_id, media_id) DO UPDATE SET
           display_name = excluded.display_name, status = 'ACTIVE', updated_at = excluded.updated_at,
           archived_at = NULL`,
      )
      .bind(id, input.courseId, input.mediaId, input.displayName, input.actorUserId, now, now),
    auditStatement(database, {
      actorUserId: input.actorUserId,
      eventType: 'PROTECTED_FILE_ATTACHED',
      mediaId: input.mediaId,
      metadata: { courseId: input.courseId },
      requestId: input.requestId,
    }),
  ]);
  return id;
}

export async function findPlayableVideo(
  database: D1Database,
  mediaId: string,
): Promise<MediaObjectLocator & { sizeBytes: number }> {
  const row = await database
    .prepare(
      `SELECT mo.id, mo.storage_bucket, mo.object_key, mo.content_type, mo.purpose,
              mo.size_bytes, mv.id AS version_id, m.id AS media_id, m.media_type
       FROM media m
       JOIN media_version mv ON mv.id = m.active_version_id AND mv.status = 'ACTIVE'
       JOIN media_object mo ON mo.media_version_id = mv.id
       WHERE m.id = ? AND m.media_type = 'VIDEO' AND m.status = 'ACTIVE'
         AND mo.purpose = 'DELIVERY' AND mo.status = 'ACTIVE' AND mo.size_bytes > 0`,
    )
    .bind(mediaId)
    .first<{
      content_type: string;
      id: string;
      media_id: string;
      media_type: MediaType;
      object_key: string;
      purpose: MediaPurpose;
      size_bytes: number;
      storage_bucket: string;
      version_id: string;
    }>();
  if (!row)
    throw new AppError(
      'VIDEO_NOT_READY',
      'The lesson video is not ready for playback',
      503,
      'dependency',
    );
  return {
    bucket: row.storage_bucket,
    contentType: row.content_type,
    id: row.id,
    key: row.object_key,
    mediaId: row.media_id,
    mediaType: row.media_type,
    purpose: row.purpose,
    sizeBytes: row.size_bytes,
    versionId: row.version_id,
  };
}

export async function findLessonImage(
  database: D1Database,
  mediaId: string,
): Promise<MediaObjectLocator> {
  const row = await database
    .prepare(
      `SELECT mo.id, mo.storage_bucket, mo.object_key, mo.content_type, mv.id AS version_id
    FROM media m JOIN media_version mv ON mv.id = m.active_version_id AND mv.status = 'ACTIVE'
    JOIN media_object mo ON mo.media_version_id = mv.id
    WHERE m.id = ? AND m.media_type = 'IMAGE' AND m.status = 'ACTIVE'
      AND mo.purpose = 'DELIVERY' AND mo.status = 'ACTIVE' AND mo.size_bytes > 0`,
    )
    .bind(mediaId)
    .first<{
      id: string;
      storage_bucket: string;
      object_key: string;
      content_type: string;
      version_id: string;
    }>();
  if (!row || !['image/png', 'image/jpeg', 'image/webp'].includes(row.content_type)) {
    throw new AppError('IMAGE_NOT_READY', 'The lesson image is not ready', 503, 'dependency');
  }
  return {
    id: row.id,
    mediaId,
    mediaType: 'IMAGE',
    versionId: row.version_id,
    purpose: 'DELIVERY',
    bucket: row.storage_bucket,
    key: row.object_key,
    contentType: row.content_type,
  };
}

export async function findProtectedFile(
  database: D1Database,
  courseId: string,
  mediaId: string,
): Promise<MediaObjectLocator & { displayName: string; filename: string }> {
  const row = await database
    .prepare(
      `SELECT mo.id, mo.storage_bucket, mo.object_key, mo.content_type, mo.purpose,
              mv.id AS version_id, m.id AS media_id, m.media_type, m.original_filename,
              cmr.display_name
       FROM course_media_resource cmr
       JOIN media m ON m.id = cmr.media_id AND m.active_version_id IS NOT NULL
       JOIN media_version mv ON mv.id = m.active_version_id AND mv.status = 'ACTIVE'
       JOIN media_object mo ON mo.media_version_id = mv.id
       WHERE cmr.course_id = ? AND cmr.media_id = ? AND cmr.status = 'ACTIVE'
         AND m.media_type = 'FILE' AND m.status = 'ACTIVE'
         AND mo.purpose = 'PROTECTED_FILE' AND mo.status = 'ACTIVE'`,
    )
    .bind(courseId, mediaId)
    .first<{
      content_type: string;
      display_name: string;
      id: string;
      media_id: string;
      media_type: MediaType;
      object_key: string;
      original_filename: string | null;
      purpose: MediaPurpose;
      storage_bucket: string;
      version_id: string;
    }>();
  if (!row)
    throw new AppError('PROTECTED_FILE_NOT_FOUND', 'Protected file not found', 404, 'validation');
  return {
    bucket: row.storage_bucket,
    contentType: row.content_type,
    displayName: row.display_name,
    filename: row.original_filename ?? row.display_name,
    id: row.id,
    key: row.object_key,
    mediaId: row.media_id,
    mediaType: row.media_type,
    purpose: row.purpose,
    versionId: row.version_id,
  };
}

export async function listProtectedFiles(
  database: D1Database,
  courseId: string,
): Promise<Array<{ displayName: string; mediaId: string }>> {
  const result = await database
    .prepare(
      `SELECT cmr.display_name, cmr.media_id
       FROM course_media_resource cmr
       JOIN media m ON m.id = cmr.media_id
       JOIN media_version mv ON mv.id = m.active_version_id
       JOIN media_object mo ON mo.media_version_id = mv.id
       WHERE cmr.course_id = ? AND cmr.status = 'ACTIVE'
         AND m.media_type = 'FILE' AND m.status = 'ACTIVE'
         AND mv.status = 'ACTIVE' AND mo.purpose = 'PROTECTED_FILE' AND mo.status = 'ACTIVE'
       ORDER BY cmr.created_at`,
    )
    .bind(courseId)
    .all<{ display_name: string; media_id: string }>();
  return result.results.map((row) => ({ displayName: row.display_name, mediaId: row.media_id }));
}

export async function requestMasterDeletion(
  database: D1Database,
  input: { actorUserId: string; mediaObjectId: string; reason: string; requestId: string },
): Promise<{ deletionRequestId: string; eligibleAt: string }> {
  const row = await database
    .prepare(
      `SELECT mo.id, mv.media_id
       FROM media_object mo JOIN media_version mv ON mv.id = mo.media_version_id
       WHERE mo.id = ? AND mo.purpose = 'MASTER' AND mo.status IN ('READY', 'UNUSED')`,
    )
    .bind(input.mediaObjectId)
    .first<{ id: string; media_id: string }>();
  if (!row)
    throw new AppError(
      'MASTER_NOT_DELETABLE',
      'Master object is not eligible for quarantine',
      409,
      'invariant',
    );
  const references = await database
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM lesson WHERE video_media_id = ? AND status != 'ARCHIVED') +
        (SELECT COUNT(*) FROM course WHERE thumbnail_media_id = ? AND status != 'ARCHIVED') +
        (SELECT COUNT(*) FROM course_publication cp
         JOIN course c ON c.published_publication_id = cp.id
         WHERE c.status != 'ARCHIVED' AND cp.thumbnail_media_id = ?) +
        (SELECT COUNT(*) FROM course_media_resource WHERE media_id = ? AND status = 'ACTIVE') AS count`,
    )
    .bind(row.media_id, row.media_id, row.media_id, row.media_id)
    .first<{ count: number }>();
  if ((references?.count ?? 0) > 0) {
    throw new AppError(
      'MEDIA_STILL_REFERENCED',
      'Remove active Media references before deleting its Master',
      409,
      'invariant',
    );
  }
  const deletionRequestId = crypto.randomUUID();
  const now = new Date().toISOString();
  const eligibleAt = masterQuarantineUntil();
  await database.batch([
    database
      .prepare(
        `INSERT INTO media_deletion_request
         (id, media_object_id, status, reason, requested_by_user_id, requested_at, eligible_at)
         VALUES (?, ?, 'QUARANTINED', ?, ?, ?, ?)`,
      )
      .bind(deletionRequestId, row.id, input.reason, input.actorUserId, now, eligibleAt),
    database
      .prepare(
        "UPDATE media_object SET status = 'QUARANTINED', quarantine_until = ?, updated_at = ? WHERE id = ?",
      )
      .bind(eligibleAt, now, row.id),
    auditStatement(database, {
      actorUserId: input.actorUserId,
      eventType: 'MASTER_DELETION_QUARANTINED',
      mediaId: row.media_id,
      mediaObjectId: row.id,
      metadata: { deletionRequestId, eligibleAt },
      reason: input.reason,
      requestId: input.requestId,
    }),
  ]);
  return { deletionRequestId, eligibleAt };
}

export async function masterDeletionForExecution(
  database: D1Database,
  requestId: string,
): Promise<MediaObjectLocator & { deletionRequestId: string }> {
  const row = await database
    .prepare(
      `SELECT dr.id AS deletion_request_id, mo.id, mo.storage_bucket, mo.object_key,
              mo.content_type, mo.purpose, mv.id AS version_id, m.id AS media_id, m.media_type
       FROM media_deletion_request dr
       JOIN media_object mo ON mo.id = dr.media_object_id
       JOIN media_version mv ON mv.id = mo.media_version_id
       JOIN media m ON m.id = mv.media_id
       WHERE dr.id = ? AND dr.status = 'QUARANTINED' AND dr.eligible_at <= ?
         AND mo.status = 'QUARANTINED'`,
    )
    .bind(requestId, new Date().toISOString())
    .first<{
      content_type: string;
      deletion_request_id: string;
      id: string;
      media_id: string;
      media_type: MediaType;
      object_key: string;
      purpose: MediaPurpose;
      storage_bucket: string;
      version_id: string;
    }>();
  if (!row) {
    throw new AppError(
      'MASTER_QUARANTINE_ACTIVE',
      'Master quarantine has not completed',
      409,
      'invariant',
    );
  }
  return {
    bucket: row.storage_bucket,
    contentType: row.content_type,
    deletionRequestId: row.deletion_request_id,
    id: row.id,
    key: row.object_key,
    mediaId: row.media_id,
    mediaType: row.media_type,
    purpose: row.purpose,
    versionId: row.version_id,
  };
}

export async function markMasterDeleted(
  database: D1Database,
  object: MediaObjectLocator & { deletionRequestId: string },
  actorUserId: string,
  requestId: string,
): Promise<void> {
  const now = new Date().toISOString();
  await database.batch([
    database
      .prepare("UPDATE media_object SET status = 'DELETED', updated_at = ? WHERE id = ?")
      .bind(now, object.id),
    database
      .prepare(
        `UPDATE media_deletion_request SET status = 'EXECUTED', executed_by_user_id = ?,
         executed_at = ? WHERE id = ?`,
      )
      .bind(actorUserId, now, object.deletionRequestId),
    auditStatement(database, {
      actorUserId,
      eventType: 'MASTER_DELETED',
      mediaId: object.mediaId,
      mediaObjectId: object.id,
      mediaVersionId: object.versionId,
      requestId,
    }),
  ]);
}

export async function mediaOperationalMetrics(
  database: D1Database,
): Promise<MediaOperationalMetrics> {
  const [objects, uploads, counters] = await Promise.all([
    database
      .prepare(
        `SELECT COUNT(*) AS object_count,
          COALESCE(SUM(CASE WHEN purpose = 'MASTER' AND status != 'DELETED' THEN size_bytes ELSE 0 END), 0) AS master_bytes,
          COALESCE(SUM(CASE WHEN purpose = 'DELIVERY' AND status != 'DELETED' THEN size_bytes ELSE 0 END), 0) AS delivery_bytes,
          COALESCE(SUM(CASE WHEN purpose = 'PROTECTED_FILE' AND status != 'DELETED' THEN size_bytes ELSE 0 END), 0) AS protected_file_bytes
         FROM media_object`,
      )
      .first<{
        delivery_bytes: number;
        master_bytes: number;
        object_count: number;
        protected_file_bytes: number;
      }>(),
    database
      .prepare(
        `SELECT
           SUM(CASE WHEN upload_type = 'MULTIPART' AND status IN ('CREATED', 'UPLOADING')
                    THEN 1 ELSE 0 END) AS orphan_multipart_uploads,
           SUM(CASE WHEN status IN ('FAILED', 'EXPIRED') THEN 1 ELSE 0 END) AS failed_or_expired_uploads
         FROM media_upload_session`,
      )
      .first<{ failed_or_expired_uploads: number; orphan_multipart_uploads: number }>(),
    database
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN metric_name = 'UPLOAD_ATTEMPT' THEN count ELSE 0 END), 0)
             AS upload_attempts,
           COALESCE(SUM(CASE WHEN metric_name = 'UPLOAD_FAILED' THEN count ELSE 0 END), 0)
             AS failed_upload_attempts,
           COALESCE(SUM(CASE WHEN metric_name = 'ORPHAN_ABORTED' THEN count ELSE 0 END), 0)
             AS orphan_aborted_uploads,
           COALESCE(SUM(CASE WHEN metric_name = 'PLAYBACK_AUTHORIZED' THEN count ELSE 0 END), 0)
             AS playback_authorizations,
           COALESCE(SUM(CASE WHEN metric_name = 'PROTECTED_FILE_DOWNLOADED' THEN count ELSE 0 END), 0)
             AS protected_file_downloads
         FROM media_operational_metric_daily`,
      )
      .first<{
        failed_upload_attempts: number;
        orphan_aborted_uploads: number;
        playback_authorizations: number;
        protected_file_downloads: number;
        upload_attempts: number;
      }>(),
  ]);
  return {
    deliveryBytes: objects?.delivery_bytes ?? 0,
    failedUploadAttempts: counters?.failed_upload_attempts ?? 0,
    failedOrExpiredUploads: uploads?.failed_or_expired_uploads ?? 0,
    masterBytes: objects?.master_bytes ?? 0,
    objectCount: objects?.object_count ?? 0,
    orphanAbortedUploads: counters?.orphan_aborted_uploads ?? 0,
    orphanMultipartUploads: uploads?.orphan_multipart_uploads ?? 0,
    playbackAuthorizations: counters?.playback_authorizations ?? 0,
    protectedFileBytes: objects?.protected_file_bytes ?? 0,
    protectedFileDownloads: counters?.protected_file_downloads ?? 0,
    uploadAttempts: counters?.upload_attempts ?? 0,
  };
}
