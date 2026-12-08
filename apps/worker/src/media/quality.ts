import { AppError } from '../errors';

export interface VideoQualityObject {
  bucket: string;
  height: number;
  key: string;
  sizeBytes: number;
  versionId: string;
}

interface ActiveVideoRow {
  bucket: string;
  duration_seconds: number | null;
  height: number | null;
  key: string;
  media_id: string;
  size_bytes: number;
  version_id: string;
}

async function activeVideo(database: D1Database, mediaId: string): Promise<ActiveVideoRow | null> {
  return database
    .prepare(
      `SELECT m.id AS media_id, mv.id AS version_id, mv.height, mv.duration_seconds,
              mo.storage_bucket AS bucket, mo.object_key AS key, mo.size_bytes
       FROM media m
       JOIN media_version mv ON mv.id=m.active_version_id AND mv.status='ACTIVE'
       JOIN media_object mo ON mo.media_version_id=mv.id AND mo.purpose='DELIVERY'
       WHERE m.id=? AND m.media_type='VIDEO' AND m.status='ACTIVE'
         AND mo.status='ACTIVE' AND mo.content_type='video/mp4' AND mo.size_bytes>0`,
    )
    .bind(mediaId)
    .first<ActiveVideoRow>();
}

/** The published lesson controls the primary media ID; clients cannot request arbitrary variants. */
export async function playableVideoQualities(
  database: D1Database,
  mediaId: string,
): Promise<VideoQualityObject[]> {
  const primary = await activeVideo(database, mediaId);
  if (!primary) throw new AppError('VIDEO_NOT_READY', 'The video is not ready', 503, 'dependency');
  if (!primary.height) return [];
  const linked = await database
    .prepare(
      `SELECT mv.id AS version_id, mv.height, mo.storage_bucket AS bucket,
              mo.object_key AS key, mo.size_bytes
       FROM media_video_quality q
       JOIN media_version mv ON mv.id=q.rendition_version_id AND mv.status='ACTIVE'
       JOIN media m ON m.id=mv.media_id AND m.active_version_id=mv.id
         AND m.media_type='VIDEO' AND m.status='ACTIVE'
       JOIN media_object mo ON mo.media_version_id=mv.id AND mo.purpose='DELIVERY'
         AND mo.status='ACTIVE' AND mo.content_type='video/mp4' AND mo.size_bytes>0
       WHERE q.primary_version_id=? AND mv.height=q.height AND mv.height<?
       ORDER BY mv.height ASC`,
    )
    .bind(primary.version_id, primary.height)
    .all<
      VideoQualityObject & {
        version_id: string;
        storage_bucket: string;
        object_key: string;
        size_bytes: number;
      }
    >();
  return [
    ...linked.results.map((item) => ({
      bucket: item.bucket,
      height: item.height,
      key: item.key,
      sizeBytes: item.size_bytes,
      versionId: item.version_id,
    })),
    {
      bucket: primary.bucket,
      height: primary.height,
      key: primary.key,
      sizeBytes: primary.size_bytes,
      versionId: primary.version_id,
    },
  ];
}

export async function listAttachedVideoQualities(database: D1Database, mediaId: string) {
  const primary = await activeVideo(database, mediaId);
  if (!primary) throw new AppError('VIDEO_NOT_READY', 'The video is not ready', 503, 'dependency');
  const linked = await database
    .prepare(
      `SELECT q.height, m.id AS media_id, m.display_name, mv.status
       FROM media_video_quality q
       JOIN media_version mv ON mv.id=q.rendition_version_id
       JOIN media m ON m.id=mv.media_id
       WHERE q.primary_version_id=? ORDER BY q.height ASC`,
    )
    .bind(primary.version_id)
    .all<{ height: number; media_id: string; display_name: string; status: string }>();
  return {
    primaryHeight: primary.height,
    renditions: linked.results.map((row) => ({
      height: row.height,
      mediaId: row.media_id,
      name: row.display_name,
      status: row.status,
    })),
  };
}

export async function attachVideoQuality(
  database: D1Database,
  primaryMediaId: string,
  renditionMediaId: string,
  actorUserId: string,
): Promise<void> {
  const [primary, rendition] = await Promise.all([
    activeVideo(database, primaryMediaId),
    activeVideo(database, renditionMediaId),
  ]);
  if (!primary || !rendition || !primary.height || !rendition.height)
    throw new AppError(
      'VIDEO_NOT_READY',
      'Both videos must be active and reviewed',
      409,
      'invariant',
    );
  if (rendition.height >= primary.height || primaryMediaId === renditionMediaId)
    throw new AppError(
      'QUALITY_INVALID',
      'Rendition must be lower than the primary video',
      400,
      'validation',
    );
  if (
    !primary.duration_seconds ||
    !rendition.duration_seconds ||
    Math.abs(primary.duration_seconds - rendition.duration_seconds) >
      Math.max(2, primary.duration_seconds * 0.01)
  )
    throw new AppError(
      'QUALITY_DURATION_MISMATCH',
      'Video durations do not match',
      400,
      'validation',
    );
  const existing = await database
    .prepare('SELECT 1 AS found FROM media_video_quality WHERE primary_version_id=? AND height=?')
    .bind(primary.version_id, rendition.height)
    .first();
  if (existing)
    throw new AppError(
      'QUALITY_ALREADY_EXISTS',
      'That quality is already linked',
      409,
      'invariant',
    );
  await database
    .prepare(
      `INSERT INTO media_video_quality
       (primary_version_id,rendition_version_id,height,created_by_user_id,created_at)
       VALUES (?,?,?,?,?)`,
    )
    .bind(
      primary.version_id,
      rendition.version_id,
      rendition.height,
      actorUserId,
      new Date().toISOString(),
    )
    .run();
}

export async function detachVideoQuality(
  database: D1Database,
  primaryMediaId: string,
  renditionMediaId: string,
): Promise<void> {
  const primary = await activeVideo(database, primaryMediaId);
  if (!primary) throw new AppError('VIDEO_NOT_READY', 'The video is not ready', 503, 'dependency');
  await database
    .prepare(
      `DELETE FROM media_video_quality WHERE primary_version_id=?
       AND rendition_version_id IN (SELECT id FROM media_version WHERE media_id=?)`,
    )
    .bind(primary.version_id, renditionMediaId)
    .run();
}
