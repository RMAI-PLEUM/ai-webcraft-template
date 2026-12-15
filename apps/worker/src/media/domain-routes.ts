import type { MediaPurpose, MediaStatus, MediaType } from '@lms/contracts';
import type { Hono } from 'hono';
import { z } from 'zod';

import { courseResourceBySlug, resolveCourseAccess } from '../access/repository';
import { createAuth } from '../auth/better-auth';
import { type AppContext, requirePermission, requireRecentAuth, roleFor } from '../auth/routes';
import { freePreviewLesson } from '../storefront/free-preview';
import { getPublishedCourse } from '../course/repository';
import { AppError } from '../errors';
import type { AppEnvironment, Bindings } from '../types';
import {
  LOCAL_OBJECT_PATH,
  localDeliveryEnabled,
  localObjectUrl,
  serveLocalObject,
  verifyLocalObjectUrl,
} from './local-delivery';
import { isMissingMultipartUploadError, validateDeliveryMetadata } from './model';
import {
  abortUploadSession,
  activateMediaVersion,
  archiveMedia,
  attachMediaToLesson,
  attachProtectedFile,
  beginUploadFinalization,
  completeUploadSession,
  createMediaVersion,
  createUploadSession,
  findPlayableVideo,
  findLessonImage,
  findProtectedFile,
  getMediaDetail,
  getUploadSession,
  listMedia,
  listProtectedFiles,
  listStaleUploadSessions,
  markMasterDeleted,
  markUploadFailed,
  masterDeletionForExecution,
  mediaOperationalMetrics,
  recordMediaMetric,
  requestMasterDeletion,
  touchUploadSession,
  type MediaObjectLocator,
} from './repository';
import { normalizeR2Etag, presignR2Object, type R2SigningCredentials } from './signing';
import {
  attachVideoQuality,
  detachVideoQuality,
  listAttachedVideoQualities,
  playableVideoQualities,
} from './quality';
import {
  nextBoundUploads,
  NEXT_UPLOAD_PART_BYTES,
  nextUploadSize,
  nextUploadUrl,
  putNextUpload,
  requireNextUploadOrigin,
} from './next-upload';

const mediaStatusSchema = z.enum([
  'UPLOADING',
  'UPLOADED',
  'VALIDATING',
  'READY',
  'ACTIVE',
  'UNUSED',
  'ARCHIVED',
  'FAILED',
]);
const createMediaBody = z.object({
  contentType: z.string().trim().min(3).max(200),
  displayName: z.string().trim().min(1).max(240),
  mediaType: z.enum(['VIDEO', 'IMAGE', 'FILE']),
  originalFilename: z.string().trim().min(1).max(240).nullable().default(null),
  resumeCompatible: z.boolean().default(false),
});
const createVersionBody = z.object({
  contentType: z.string().trim().min(3).max(200),
  resumeCompatible: z.boolean().default(false),
});
const createUploadBody = z.object({
  expectedSizeBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  uploadType: z.enum(['DIRECT', 'MULTIPART']),
});
const partBody = z.object({ partNumber: z.number().int().min(1).max(10_000) });
const completeBody = z.object({
  metadata: z.object({
    audioCodec: z.string().trim().min(1).max(80).nullable().optional(),
    checksumSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .nullable()
      .optional(),
    durationSeconds: z.number().positive().nullable().optional(),
    height: z.number().int().positive().nullable().optional(),
    videoCodec: z.string().trim().min(1).max(80).nullable().optional(),
    width: z.number().int().positive().nullable().optional(),
  }),
  parts: z
    .array(
      z.object({
        etag: z.string().trim().min(1).max(1024),
        partNumber: z.number().int().min(1).max(10_000),
        sizeBytes: z.number().int().positive().optional(),
      }),
    )
    .max(10_000)
    .default([]),
});
const reasonBody = z.object({ reason: z.string().trim().min(10).max(1_000) });
const activateBody = reasonBody.extend({
  typedConfirmation: z.literal('ACTIVATE MEDIA VERSION'),
});
const attachLessonBody = reasonBody.extend({ mediaId: z.uuid() });
const attachFileBody = z.object({
  displayName: z.string().trim().min(1).max(240),
  mediaId: z.uuid(),
});
const attachQualityBody = z.object({ renditionMediaId: z.uuid() });
const archiveBody = reasonBody.extend({ typedConfirmation: z.literal('ARCHIVE MEDIA') });
const quarantineBody = reasonBody.extend({ typedConfirmation: z.literal('QUARANTINE MASTER') });
const deleteMasterBody = reasonBody.extend({ typedConfirmation: z.literal('DELETE MASTER') });

interface MediaStorageConfig {
  credentials: R2SigningCredentials;
  delivery: { bucket: R2Bucket; name: string };
  files?: { bucket: R2Bucket; name: string };
  master: { bucket: R2Bucket; name: string };
  playbackTtlSeconds: number;
}

function requiredBinding(env: Bindings, name: keyof Bindings): string {
  const value = env[name];
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(
      'MEDIA_NOT_CONFIGURED',
      'Media storage is not configured',
      503,
      'dependency',
    );
  }
  return value.trim();
}

/** How long a clip link works: PLAYBACK_URL_TTL_SECONDS, 30 to 1,800 seconds (default 1,800). */
export function playbackTtlSeconds(env: Pick<Bindings, 'PLAYBACK_URL_TTL_SECONDS'>): number {
  const ttl = Number(env.PLAYBACK_URL_TTL_SECONDS ?? '1800');
  if (!Number.isInteger(ttl) || ttl < 30 || ttl > 1_800) {
    throw new AppError('MEDIA_TTL_INVALID', 'Playback URL lifetime is invalid', 500, 'invariant');
  }
  return ttl;
}

function storageConfig(env: Bindings): MediaStorageConfig {
  if (!env.MEDIA_MASTER || !env.MEDIA_DELIVERY) {
    throw new AppError(
      'MEDIA_BUCKET_NOT_CONFIGURED',
      'Media storage is not configured',
      503,
      'dependency',
    );
  }
  const ttl = playbackTtlSeconds(env);
  return {
    credentials: {
      accessKeyId: requiredBinding(env, 'R2_ACCESS_KEY_ID'),
      accountId: requiredBinding(env, 'R2_ACCOUNT_ID'),
      secretAccessKey: requiredBinding(env, 'R2_SECRET_ACCESS_KEY'),
    },
    delivery: {
      bucket: env.MEDIA_DELIVERY,
      name: requiredBinding(env, 'MEDIA_DELIVERY_BUCKET'),
    },
    ...(env.MEDIA_FILES && env.MEDIA_FILES_BUCKET
      ? { files: { bucket: env.MEDIA_FILES, name: env.MEDIA_FILES_BUCKET } }
      : {}),
    master: { bucket: env.MEDIA_MASTER, name: requiredBinding(env, 'MEDIA_MASTER_BUCKET') },
    playbackTtlSeconds: ttl,
  };
}

function parseBody<T>(result: { data?: T; success: boolean }): T {
  if (!result.success) {
    throw new AppError('INVALID_REQUEST', 'The request is invalid', 400, 'validation');
  }
  return result.data as T;
}

function publicCreatedVersion(created: Awaited<ReturnType<typeof createMediaVersion>>) {
  return {
    mediaId: created.mediaId,
    objects: created.objects.map((object) => ({
      contentType: object.contentType,
      id: object.id,
      purpose: object.purpose,
    })),
    versionId: created.versionId,
    versionNumber: created.versionNumber,
  };
}

async function jsonBody(context: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  return context.req.json().catch(() => null);
}

async function requireMediaAdministrator(context: AppContext, recent = false) {
  const auth = createAuth(context.env.DB, context.get('config'));
  const actor = await requirePermission(context, auth, 'media:manage');
  if (recent) await requireRecentAuth(context, actor);
  return actor;
}

function specsFor(
  config: MediaStorageConfig,
  mediaType: MediaType,
  contentType: string,
): Array<{ bucket: string; contentType: string; purpose: MediaPurpose }> {
  if (mediaType === 'VIDEO') {
    if (contentType !== 'video/mp4') {
      throw new AppError('VIDEO_MUST_BE_MP4', 'V1 video must use video/mp4', 400, 'validation');
    }
    return [
      { bucket: config.master.name, contentType, purpose: 'MASTER' },
      { bucket: config.delivery.name, contentType, purpose: 'DELIVERY' },
    ];
  }
  if (mediaType === 'FILE') {
    if (!config.files) {
      throw new AppError(
        'MEDIA_FILES_NOT_CONFIGURED',
        'Protected file storage is not configured',
        503,
        'dependency',
      );
    }
    return [{ bucket: config.files.name, contentType, purpose: 'PROTECTED_FILE' }];
  }
  return [{ bucket: config.delivery.name, contentType, purpose: 'DELIVERY' }];
}

function r2Bucket(config: MediaStorageConfig, bucketName: string): R2Bucket {
  if (bucketName === config.master.name) return config.master.bucket;
  if (bucketName === config.delivery.name) return config.delivery.bucket;
  if (config.files && bucketName === config.files.name) return config.files.bucket;
  throw new AppError(
    'MEDIA_BUCKET_REJECTED',
    'Media object uses an unauthorized bucket',
    500,
    'invariant',
  );
}

/**
 * Images (covers, lesson images) are always read through a bound bucket, so they need no R2 API
 * keys. Only buckets named in MEDIA_*_BUCKET are allowed; anything else fails closed.
 */
export function boundImageBucket(env: Bindings, bucketName: string): R2Bucket {
  const allowed: Array<[R2Bucket | undefined, string | undefined]> = [
    [env.MEDIA_DELIVERY, env.MEDIA_DELIVERY_BUCKET],
    [env.MEDIA_MASTER, env.MEDIA_MASTER_BUCKET],
    [env.MEDIA_FILES, env.MEDIA_FILES_BUCKET],
  ];
  for (const [bucket, name] of allowed) {
    if (bucket && name && name === bucketName) return bucket;
  }
  throw new AppError(
    'MEDIA_BUCKET_REJECTED',
    'Media object uses an unauthorized bucket',
    500,
    'invariant',
  );
}

function ensureUploadType(object: MediaObjectLocator, uploadType: 'DIRECT' | 'MULTIPART'): void {
  if (object.purpose === 'MASTER' && uploadType !== 'MULTIPART') {
    throw new AppError(
      'MASTER_REQUIRES_MULTIPART',
      'Master uploads must use multipart',
      400,
      'validation',
    );
  }
  if (object.purpose !== 'MASTER' && uploadType !== 'DIRECT') {
    throw new AppError(
      'DIRECT_UPLOAD_REQUIRED',
      'This object must use direct upload',
      400,
      'validation',
    );
  }
}

async function issuePlaybackGrant(
  context: AppContext,
  object: Awaited<ReturnType<typeof findPlayableVideo>>,
) {
  if (localDeliveryEnabled(context.env)) return localPlaybackGrant(context, object);
  const config = storageConfig(context.env);
  r2Bucket(config, object.bucket);
  const issuedAt = Date.now();
  const expiresAt = issuedAt + config.playbackTtlSeconds * 1_000;
  const refreshLeadSeconds = Math.max(60, Math.min(300, Math.floor(config.playbackTtlSeconds / 4)));
  const url = await presignR2Object({
    bucket: object.bucket,
    credentials: config.credentials,
    expiresInSeconds: config.playbackTtlSeconds,
    key: object.key,
    method: 'GET',
  });
  const qualities = await playableVideoQualities(context.env.DB, object.mediaId);
  const signedQualities =
    qualities.length > 1
      ? await Promise.all(
          qualities.map(async (quality) => {
            r2Bucket(config, quality.bucket);
            return {
              contentLength: quality.sizeBytes,
              height: quality.height,
              url:
                quality.versionId === object.versionId
                  ? url
                  : await presignR2Object({
                      bucket: quality.bucket,
                      credentials: config.credentials,
                      expiresInSeconds: config.playbackTtlSeconds,
                      key: quality.key,
                      method: 'GET',
                    }),
            };
          }),
        )
      : undefined;
  await recordMediaMetric(context.env.DB, 'PLAYBACK_AUTHORIZED');
  context.header('Cache-Control', 'private, no-store');
  return {
    contentLength: object.sizeBytes,
    expiresAt: new Date(expiresAt).toISOString(),
    mediaVersionId: object.versionId,
    refreshAt: new Date(expiresAt - refreshLeadSeconds * 1_000).toISOString(),
    url,
    ...(signedQualities ? { qualities: signedQualities } : {}),
  };
}

/** Local worker only: the same grant shape, served by the bound bucket (see local-delivery). */
async function localPlaybackGrant(
  context: AppContext,
  object: Awaited<ReturnType<typeof findPlayableVideo>>,
) {
  boundImageBucket(context.env, object.bucket);
  // Same lifetime setting as the demo site, so a short one makes the old-link check quick.
  const ttl = playbackTtlSeconds(context.env);
  const expiresAt = Date.now() + ttl * 1_000;
  const refreshLeadSeconds = Math.max(60, Math.min(300, Math.floor(ttl / 4)));
  await recordMediaMetric(context.env.DB, 'PLAYBACK_AUTHORIZED');
  context.header('Cache-Control', 'private, no-store');
  return {
    contentLength: object.sizeBytes,
    expiresAt: new Date(expiresAt).toISOString(),
    mediaVersionId: object.versionId,
    refreshAt: new Date(expiresAt - refreshLeadSeconds * 1_000).toISOString(),
    url: await localObjectUrl(context.env, {
      bucket: object.bucket,
      key: object.key,
      expiresInSeconds: ttl,
    }),
  };
}

export async function cleanupExpiredMediaUploads(
  env: Bindings,
  requestId: string | null = null,
): Promise<{ aborted: number; failed: number }> {
  const config = storageConfig(env);
  const candidates = await listStaleUploadSessions(env.DB);
  let aborted = 0;
  let failed = 0;
  for (const session of candidates) {
    try {
      if (session.providerUploadId) {
        try {
          await r2Bucket(config, session.bucket)
            .resumeMultipartUpload(session.key, session.providerUploadId)
            .abort();
        } catch (error) {
          if (!isMissingMultipartUploadError(error)) throw error;
        }
      }
      await abortUploadSession(env.DB, session, null, requestId, 'UPLOAD_EXPIRED');
      aborted += 1;
    } catch {
      failed += 1;
    }
  }
  return { aborted, failed };
}

export function registerMediaRoutes(app: Hono<AppEnvironment>): void {
  app.get(LOCAL_OBJECT_PATH, async (context) => {
    if (!localDeliveryEnabled(context.env))
      throw new AppError('NOT_FOUND', 'Not found', 404, 'validation');
    const target = await verifyLocalObjectUrl(context.env, new URL(context.req.url));
    if (!target)
      throw new AppError(
        'LOCAL_OBJECT_URL_INVALID',
        'The media link is invalid',
        403,
        'authorization',
      );
    return serveLocalObject(
      boundImageBucket(context.env, target.bucket),
      target.key,
      target.filename,
      context.req.header('range') ?? null,
    );
  });

  for (const path of [
    '/api/admin/media/uploads/:uploadSessionId/bytes',
    '/api/admin/media/uploads/:uploadSessionId/bytes/:partNumber',
  ]) {
    app.put(path, async (context) => {
      if (!nextBoundUploads(context.env))
        throw new AppError('NOT_FOUND', 'Not found', 404, 'validation');
      const actor = await requireMediaAdministrator(context);
      const config = storageConfig(context.env);
      return putNextUpload(context, actor, (name) => r2Bucket(config, name));
    });
  }
  app.get('/api/admin/media', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'media:read-library');
    const requestedStatus = context.req.query('status');
    const parsed = mediaStatusSchema.safeParse(requestedStatus);
    if (requestedStatus !== undefined && !parsed.success) {
      throw new AppError('INVALID_MEDIA_STATUS', 'Media status is invalid', 400, 'validation');
    }
    const status: MediaStatus | undefined = parsed.success ? parsed.data : undefined;
    return context.json({ media: await listMedia(context.env.DB, status) });
  });

  app.get('/api/admin/media/metrics', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'media:read-library');
    return context.json(await mediaOperationalMetrics(context.env.DB));
  });

  app.get('/api/admin/media/:mediaId', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'media:read-library');
    return context.json(await getMediaDetail(context.env.DB, context.req.param('mediaId')));
  });

  app.get('/api/admin/media/:mediaId/qualities', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'media:read-library');
    context.header('Cache-Control', 'private, no-store');
    return context.json(
      await listAttachedVideoQualities(context.env.DB, context.req.param('mediaId')),
    );
  });

  app.post('/api/admin/media/:mediaId/qualities', async (context) => {
    const actor = await requireMediaAdministrator(context, true);
    const body = parseBody(attachQualityBody.safeParse(await jsonBody(context)));
    await attachVideoQuality(
      context.env.DB,
      context.req.param('mediaId'),
      body.renditionMediaId,
      actor.user.id,
    );
    return context.json({ attached: true }, 201);
  });

  app.delete('/api/admin/media/:mediaId/qualities/:renditionMediaId', async (context) => {
    await requireMediaAdministrator(context, true);
    await detachVideoQuality(
      context.env.DB,
      context.req.param('mediaId'),
      context.req.param('renditionMediaId'),
    );
    return context.json({ detached: true });
  });

  app.post('/api/admin/media', async (context) => {
    const actor = await requireMediaAdministrator(context, true);
    const body = parseBody(createMediaBody.safeParse(await jsonBody(context)));
    const config = storageConfig(context.env);
    const created = await createMediaVersion(context.env.DB, {
      actorUserId: actor.user.id,
      displayName: body.displayName,
      mediaType: body.mediaType,
      objects: specsFor(config, body.mediaType, body.contentType),
      originalFilename: body.originalFilename,
      requestId: context.get('requestId'),
      resumeCompatible: body.resumeCompatible,
    });
    return context.json(publicCreatedVersion(created), 201);
  });

  app.post('/api/admin/media/:mediaId/versions', async (context) => {
    const actor = await requireMediaAdministrator(context, true);
    const body = parseBody(createVersionBody.safeParse(await jsonBody(context)));
    const existing = await getMediaDetail(context.env.DB, context.req.param('mediaId'));
    const config = storageConfig(context.env);
    const created = await createMediaVersion(context.env.DB, {
      actorUserId: actor.user.id,
      mediaId: existing.item.id,
      objects: specsFor(config, existing.item.mediaType, body.contentType),
      requestId: context.get('requestId'),
      resumeCompatible: body.resumeCompatible,
    });
    return context.json(publicCreatedVersion(created), 201);
  });

  app.post('/api/admin/media/objects/:objectId/uploads', async (context) => {
    const actor = await requireMediaAdministrator(context, true);
    const body = parseBody(createUploadBody.safeParse(await jsonBody(context)));
    const config = storageConfig(context.env);
    const detail = await context.env.DB.prepare(
      `SELECT mo.storage_bucket, mo.object_key, mo.content_type, mo.purpose
         FROM media_object mo WHERE mo.id = ?`,
    )
      .bind(context.req.param('objectId'))
      .first<{
        content_type: string;
        object_key: string;
        purpose: MediaPurpose;
        storage_bucket: string;
      }>();
    if (!detail)
      throw new AppError('MEDIA_OBJECT_NOT_FOUND', 'Media object not found', 404, 'validation');
    const object: MediaObjectLocator = {
      bucket: detail.storage_bucket,
      contentType: detail.content_type,
      id: context.req.param('objectId'),
      key: detail.object_key,
      mediaId: '',
      mediaType: 'FILE',
      purpose: detail.purpose,
      versionId: '',
    };
    ensureUploadType(object, body.uploadType);
    const boundUpload = nextBoundUploads(context.env);
    if (boundUpload) {
      requireNextUploadOrigin(context);
      nextUploadSize(body.expectedSizeBytes);
    }
    // Keep the existing production S3 transport unchanged. Next delivery files
    // above one bounded chunk use R2 multipart through authenticated Worker calls.
    const uploadType =
      boundUpload && body.expectedSizeBytes! > NEXT_UPLOAD_PART_BYTES
        ? 'MULTIPART'
        : body.uploadType;
    const bucket = r2Bucket(config, object.bucket);
    let providerUploadId: string | null = null;
    let session: Awaited<ReturnType<typeof createUploadSession>> | null = null;
    if (uploadType === 'MULTIPART') {
      const upload = await bucket.createMultipartUpload(object.key, {
        httpMetadata: { contentType: object.contentType },
      });
      providerUploadId = upload.uploadId;
    }
    try {
      session = await createUploadSession(context.env.DB, {
        actorUserId: actor.user.id,
        expectedSizeBytes: body.expectedSizeBytes,
        mediaObjectId: object.id,
        providerUploadId,
        requestId: context.get('requestId'),
        uploadType,
      });
      context.header('Cache-Control', 'no-store');
      if (uploadType === 'MULTIPART') {
        return context.json(
          {
            expiresAt: session.expiresAt,
            uploadSessionId: session.uploadSessionId,
            ...(boundUpload ? { uploadType, contentType: session.contentType } : {}),
          },
          201,
        );
      }
      if (boundUpload)
        return context.json(
          {
            contentType: session.contentType,
            expiresAt: session.expiresAt,
            method: 'PUT',
            uploadSessionId: session.uploadSessionId,
            url: nextUploadUrl(session.uploadSessionId),
            uploadType,
          },
          201,
        );
      const expiresInSeconds = 15 * 60;
      const url = await presignR2Object({
        bucket: session.bucket,
        contentType: session.contentType,
        credentials: config.credentials,
        expiresInSeconds,
        key: session.key,
        method: 'PUT',
      });
      return context.json(
        {
          contentType: session.contentType,
          expiresAt: new Date(Date.now() + expiresInSeconds * 1_000).toISOString(),
          method: 'PUT',
          uploadSessionId: session.uploadSessionId,
          url,
        },
        201,
      );
    } catch (error) {
      if (providerUploadId) {
        await bucket
          .resumeMultipartUpload(object.key, providerUploadId)
          .abort()
          .catch(() => undefined);
      }
      if (session) {
        await abortUploadSession(
          context.env.DB,
          session,
          actor.user.id,
          context.get('requestId'),
        ).catch(() => undefined);
      }
      throw error;
    }
  });

  app.post('/api/admin/media/uploads/:uploadSessionId/parts', async (context) => {
    const actor = await requireMediaAdministrator(context);
    const body = parseBody(partBody.safeParse(await jsonBody(context)));
    const session = await getUploadSession(
      context.env.DB,
      context.req.param('uploadSessionId'),
      actor.user.id,
    );
    if (session.uploadType !== 'MULTIPART' || !session.providerUploadId) {
      throw new AppError(
        'MULTIPART_SESSION_REQUIRED',
        'Multipart upload session required',
        409,
        'invariant',
      );
    }
    if (nextBoundUploads(context.env)) {
      requireNextUploadOrigin(context);
      if (
        !Number.isFinite(Date.parse(session.expiresAt)) ||
        Date.parse(session.expiresAt) <= Date.now() ||
        !['CREATED', 'UPLOADING'].includes(session.status) ||
        body.partNumber >
          Math.ceil(nextUploadSize(session.expectedSizeBytes) / NEXT_UPLOAD_PART_BYTES)
      )
        throw new AppError(
          'UPLOAD_SESSION_INACTIVE',
          'รายการหรือส่วนอัปโหลดไม่ถูกต้อง',
          409,
          'invariant',
        );
      context.header('Cache-Control', 'private, no-store');
      return context.json({
        contentType: session.contentType,
        expiresAt: session.expiresAt,
        partNumber: body.partNumber,
        url: nextUploadUrl(session.uploadSessionId, body.partNumber),
      });
    }
    await touchUploadSession(context.env.DB, session.uploadSessionId, actor.user.id);
    const config = storageConfig(context.env);
    r2Bucket(config, session.bucket);
    const expiresInSeconds = 15 * 60;
    const url = await presignR2Object({
      bucket: session.bucket,
      contentType: session.contentType,
      credentials: config.credentials,
      expiresInSeconds,
      key: session.key,
      method: 'PUT',
      query: { partNumber: String(body.partNumber), uploadId: session.providerUploadId },
    });
    context.header('Cache-Control', 'no-store');
    return context.json({
      contentType: session.contentType,
      expiresAt: new Date(Date.now() + expiresInSeconds * 1_000).toISOString(),
      partNumber: body.partNumber,
      url,
    });
  });

  app.post('/api/admin/media/uploads/:uploadSessionId/heartbeat', async (context) => {
    const actor = await requireMediaAdministrator(context);
    await touchUploadSession(context.env.DB, context.req.param('uploadSessionId'), actor.user.id);
    return context.json({ active: true });
  });

  app.post('/api/admin/media/uploads/:uploadSessionId/complete', async (context) => {
    const actor = await requireMediaAdministrator(context);
    const body = parseBody(completeBody.safeParse(await jsonBody(context)));
    const session = await beginUploadFinalization(
      context.env.DB,
      context.req.param('uploadSessionId'),
      actor.user.id,
    );
    const config = storageConfig(context.env);
    const bucket = r2Bucket(config, session.bucket);
    try {
      let head: R2Object;
      if (session.uploadType === 'MULTIPART') {
        if (!session.providerUploadId || body.parts.length === 0) {
          throw new AppError(
            'MULTIPART_PARTS_REQUIRED',
            'Multipart completion requires uploaded parts',
            400,
            'validation',
          );
        }
        await bucket.resumeMultipartUpload(session.key, session.providerUploadId).complete(
          body.parts.map((part) => ({
            etag: normalizeR2Etag(part.etag),
            partNumber: part.partNumber,
          })),
        );
        const completedObject = await bucket.head(session.key);
        if (!completedObject) {
          throw new AppError(
            'UPLOADED_OBJECT_MISSING',
            'Completed multipart object was not found',
            409,
            'dependency',
          );
        }
        head = completedObject;
      } else {
        const object = await bucket.head(session.key);
        if (!object)
          throw new AppError(
            'UPLOADED_OBJECT_MISSING',
            'Uploaded object was not found',
            409,
            'dependency',
          );
        head = object;
      }
      if (head.size <= 0 || head.httpMetadata?.contentType !== session.contentType) {
        throw new AppError(
          'MEDIA_OBJECT_INVALID',
          'Uploaded object metadata is invalid',
          409,
          'invariant',
        );
      }
      const errors = validateDeliveryMetadata({
        contentType: session.contentType,
        durationSeconds: body.metadata.durationSeconds ?? null,
        height: body.metadata.height ?? null,
        mediaType: session.mediaType,
        sizeBytes: head.size,
        width: body.metadata.width ?? null,
      });
      if (session.purpose !== 'MASTER' && errors.length > 0) {
        throw new AppError(
          'MEDIA_VALIDATION_FAILED',
          `Media validation failed: ${errors.join(', ')}`,
          409,
          'invariant',
        );
      }
      await completeUploadSession(
        context.env.DB,
        session,
        {
          audioCodec: body.metadata.audioCodec ?? null,
          checksumSha256: body.metadata.checksumSha256 ?? null,
          durationSeconds: body.metadata.durationSeconds ?? null,
          etag: head.httpEtag,
          height: body.metadata.height ?? null,
          sizeBytes: head.size,
          videoCodec: body.metadata.videoCodec ?? null,
          width: body.metadata.width ?? null,
        },
        body.parts,
        context.get('requestId'),
      );
      return context.json({ completed: true, sizeBytes: head.size });
    } catch (error) {
      await markUploadFailed(
        context.env.DB,
        session,
        error instanceof AppError ? error.code : 'PROVIDER_FINALIZE_FAILED',
      );
      throw error;
    }
  });

  app.post('/api/admin/media/uploads/:uploadSessionId/abort', async (context) => {
    const actor = await requireMediaAdministrator(context);
    const session = await getUploadSession(
      context.env.DB,
      context.req.param('uploadSessionId'),
      actor.user.id,
    );
    if (!['CREATED', 'UPLOADING', 'FAILED'].includes(session.status)) {
      throw new AppError(
        'UPLOAD_SESSION_INACTIVE',
        'Upload session is not active',
        409,
        'invariant',
      );
    }
    if (session.providerUploadId) {
      const config = storageConfig(context.env);
      await r2Bucket(config, session.bucket)
        .resumeMultipartUpload(session.key, session.providerUploadId)
        .abort();
    }
    await abortUploadSession(context.env.DB, session, actor.user.id, context.get('requestId'));
    return context.json({ aborted: true });
  });

  app.post('/api/admin/media/uploads/cleanup', async (context) => {
    await requireMediaAdministrator(context, true);
    return context.json(await cleanupExpiredMediaUploads(context.env, context.get('requestId')));
  });

  app.post('/api/admin/media/:mediaId/versions/:versionId/activate', async (context) => {
    const actor = await requireMediaAdministrator(context, true);
    const body = parseBody(activateBody.safeParse(await jsonBody(context)));
    await activateMediaVersion(
      context.env.DB,
      context.req.param('mediaId'),
      context.req.param('versionId'),
      actor.user.id,
      context.get('requestId'),
      body.reason,
    );
    return context.json({ activated: true });
  });

  app.post('/api/admin/courses/:courseId/lessons/:lessonId/video-media', async (context) => {
    const actor = await requireMediaAdministrator(context);
    const body = parseBody(attachLessonBody.safeParse(await jsonBody(context)));
    await attachMediaToLesson(context.env.DB, {
      actorUserId: actor.user.id,
      courseId: context.req.param('courseId'),
      lessonId: context.req.param('lessonId'),
      mediaId: body.mediaId,
      reason: body.reason,
      requestId: context.get('requestId'),
    });
    return context.json({ attached: true });
  });

  app.post('/api/admin/courses/:courseId/protected-resources', async (context) => {
    const actor = await requireMediaAdministrator(context);
    const body = parseBody(attachFileBody.safeParse(await jsonBody(context)));
    const id = await attachProtectedFile(context.env.DB, {
      actorUserId: actor.user.id,
      courseId: context.req.param('courseId'),
      displayName: body.displayName,
      mediaId: body.mediaId,
      requestId: context.get('requestId'),
    });
    return context.json({ id }, 201);
  });

  app.post('/api/admin/media/:mediaId/archive', async (context) => {
    const actor = await requireMediaAdministrator(context, true);
    const body = parseBody(archiveBody.safeParse(await jsonBody(context)));
    await archiveMedia(context.env.DB, {
      actorUserId: actor.user.id,
      mediaId: context.req.param('mediaId'),
      reason: body.reason,
      requestId: context.get('requestId'),
    });
    return context.json({ archived: true });
  });

  app.post('/api/admin/media/master-objects/:objectId/quarantine', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'security:super-admin');
    await requireRecentAuth(context, actor);
    const body = parseBody(quarantineBody.safeParse(await jsonBody(context)));
    return context.json(
      await requestMasterDeletion(context.env.DB, {
        actorUserId: actor.user.id,
        mediaObjectId: context.req.param('objectId'),
        reason: body.reason,
        requestId: context.get('requestId'),
      }),
      202,
    );
  });

  app.post('/api/admin/media/master-deletions/:deletionRequestId/execute', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const actor = await requirePermission(context, auth, 'security:super-admin');
    await requireRecentAuth(context, actor);
    parseBody(deleteMasterBody.safeParse(await jsonBody(context)));
    const object = await masterDeletionForExecution(
      context.env.DB,
      context.req.param('deletionRequestId'),
    );
    const config = storageConfig(context.env);
    await r2Bucket(config, object.bucket).delete(object.key);
    await markMasterDeleted(context.env.DB, object, actor.user.id, context.get('requestId'));
    return context.json({ deleted: true });
  });

  app.get('/api/admin/media/:mediaId/preview', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'course:preview');
    const object = await findPlayableVideo(context.env.DB, context.req.param('mediaId'));
    return context.json(await issuePlaybackGrant(context, object));
  });

  async function imageResponse(
    context: AppContext,
    mediaId: string,
    cacheControl = 'private, no-store',
  ) {
    const locator = await findLessonImage(context.env.DB, mediaId);
    const object = await boundImageBucket(context.env, locator.bucket).get(locator.key);
    if (!object) throw new AppError('IMAGE_NOT_FOUND', 'Image object not found', 404, 'dependency');
    context.header('Content-Type', locator.contentType);
    context.header('Cache-Control', cacheControl);
    context.header('X-Content-Type-Options', 'nosniff');
    context.header('Cross-Origin-Resource-Policy', 'same-origin');
    return context.body(object.body);
  }

  app.get('/api/admin/media/:mediaId/image-preview', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'course:preview');
    return imageResponse(context, context.req.param('mediaId'));
  });

  // Public catalog cover: only the cover chosen by a published, LISTED snapshot.
  app.get('/api/public/courses/:slug/cover', async (context) => {
    const row = await context.env.DB.prepare(
      `SELECT cp.thumbnail_media_id AS mediaId
       FROM course c JOIN course_publication cp ON cp.id = c.published_publication_id
       WHERE c.slug = ? AND c.status = 'PUBLISHED' AND cp.visibility = 'LISTED'`,
    )
      .bind(context.req.param('slug'))
      .first<{ mediaId: string | null }>();
    if (!row?.mediaId)
      throw new AppError('IMAGE_NOT_FOUND', 'Public course cover not found', 404, 'validation');
    return imageResponse(context, row.mediaId, 'public, max-age=300');
  });

  app.get('/api/learning/courses/:slug/thumbnail', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'course:read-published');
    if (roleFor(session) !== 'student')
      throw new AppError(
        'STUDENT_ROUTE_REQUIRED',
        'Student access is required',
        403,
        'authorization',
      );
    const resource = await courseResourceBySlug(context.env.DB, context.req.param('slug'));
    const access = await resolveCourseAccess(context.env.DB, session.user.id, resource);
    if (!access.allowed)
      throw new AppError('IMAGE_ACCESS_DENIED', access.reason, 403, 'authorization');
    const course = await getPublishedCourse(context.env.DB, context.req.param('slug'));
    if (!course.thumbnailMediaId)
      throw new AppError('IMAGE_NOT_FOUND', 'Published course cover not found', 404, 'validation');
    // The published snapshot chooses the image; clients cannot supply an arbitrary Media ID.
    return imageResponse(context, course.thumbnailMediaId);
  });

  app.get('/api/learning/courses/:slug/lessons/:lessonId/images/:mediaId', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'course:read-published');
    if (roleFor(session) !== 'student')
      throw new AppError(
        'STUDENT_ROUTE_REQUIRED',
        'Student access is required',
        403,
        'authorization',
      );
    const resource = await courseResourceBySlug(context.env.DB, context.req.param('slug'));
    const access = await resolveCourseAccess(context.env.DB, session.user.id, resource);
    if (!access.allowed)
      throw new AppError('IMAGE_ACCESS_DENIED', access.reason, 403, 'authorization');
    const course = await getPublishedCourse(context.env.DB, context.req.param('slug'));
    const lesson = course.modules
      .flatMap((module) => module.lessons)
      .find((item) => item.id === context.req.param('lessonId'));
    const mediaId = context.req.param('mediaId');
    if (!lesson?.content.some((block) => block.type === 'image' && block.mediaId === mediaId))
      throw new AppError('IMAGE_NOT_FOUND', 'Published lesson image not found', 404, 'validation');
    return imageResponse(context, mediaId);
  });

  // Free-preview playback for any signed-in account; the lesson must be flagged free.
  app.get('/api/learning/courses/:slug/preview/:lessonId/video-playback', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'course:read-published');
    const { lesson } = await freePreviewLesson(
      context.env.DB,
      context.req.param('slug'),
      context.req.param('lessonId'),
    );
    if (!lesson.videoMediaId)
      throw new AppError('VIDEO_NOT_FOUND', 'This lesson has no playable video', 404, 'validation');
    const object = await findPlayableVideo(context.env.DB, lesson.videoMediaId);
    context.get('logger').info('media.preview_playback_authorized', {
      lesson_id: lesson.id,
      media_id: object.mediaId,
      media_version_id: object.versionId,
      user_id: session.user.id,
    });
    return context.json(await issuePlaybackGrant(context, object));
  });

  app.get('/api/learning/courses/:slug/preview/:lessonId/images/:mediaId', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    await requirePermission(context, auth, 'course:read-published');
    const { lesson } = await freePreviewLesson(
      context.env.DB,
      context.req.param('slug'),
      context.req.param('lessonId'),
    );
    const mediaId = context.req.param('mediaId');
    if (!lesson.content.some((block) => block.type === 'image' && block.mediaId === mediaId))
      throw new AppError('IMAGE_NOT_FOUND', 'Preview lesson image not found', 404, 'validation');
    return imageResponse(context, mediaId);
  });

  app.get('/api/learning/courses/:slug/lessons/:lessonId/video-playback', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'course:read-published');
    if (roleFor(session) !== 'student') {
      throw new AppError(
        'STUDENT_ROUTE_REQUIRED',
        'Student access is required',
        403,
        'authorization',
      );
    }
    const resource = await courseResourceBySlug(context.env.DB, context.req.param('slug'));
    const access = await resolveCourseAccess(context.env.DB, session.user.id, resource);
    if (!access.allowed) {
      throw new AppError('VIDEO_ACCESS_DENIED', access.reason, 403, 'authorization');
    }
    const course = await getPublishedCourse(context.env.DB, context.req.param('slug'));
    const lesson = course.modules
      .flatMap((module) => module.lessons)
      .find((item) => item.id === context.req.param('lessonId'));
    if (!lesson)
      throw new AppError('LESSON_NOT_FOUND', 'Published lesson not found', 404, 'validation');
    if (!lesson.videoMediaId) {
      throw new AppError('VIDEO_NOT_FOUND', 'This lesson has no playable video', 404, 'validation');
    }
    const object = await findPlayableVideo(context.env.DB, lesson.videoMediaId);
    context.get('logger').info('media.playback_authorized', {
      lesson_id: lesson.id,
      media_id: object.mediaId,
      media_version_id: object.versionId,
      user_id: session.user.id,
    });
    return context.json(await issuePlaybackGrant(context, object));
  });

  app.get('/api/learning/courses/:slug/resources/:mediaId/download', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'course:read-published');
    if (roleFor(session) !== 'student') {
      throw new AppError(
        'STUDENT_ROUTE_REQUIRED',
        'Student access is required',
        403,
        'authorization',
      );
    }
    const resource = await courseResourceBySlug(context.env.DB, context.req.param('slug'));
    const access = await resolveCourseAccess(context.env.DB, session.user.id, resource);
    if (!access.allowed) {
      throw new AppError('FILE_ACCESS_DENIED', access.reason, 403, 'authorization');
    }
    const file = await findProtectedFile(context.env.DB, resource.id, context.req.param('mediaId'));
    if (localDeliveryEnabled(context.env)) {
      boundImageBucket(context.env, file.bucket);
      await recordMediaMetric(context.env.DB, 'PROTECTED_FILE_DOWNLOADED');
      context.header('Cache-Control', 'private, no-store');
      return context.json({
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        filename: file.filename,
        mediaVersionId: file.versionId,
        url: await localObjectUrl(context.env, {
          bucket: file.bucket,
          key: file.key,
          expiresInSeconds: 600,
          filename: file.filename,
        }),
      });
    }
    const config = storageConfig(context.env);
    r2Bucket(config, file.bucket);
    const expiresInSeconds = Math.min(10 * 60, config.playbackTtlSeconds);
    const url = await presignR2Object({
      bucket: file.bucket,
      credentials: config.credentials,
      expiresInSeconds,
      key: file.key,
      method: 'GET',
      query: {
        'response-content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      },
    });
    await recordMediaMetric(context.env.DB, 'PROTECTED_FILE_DOWNLOADED');
    context.header('Cache-Control', 'private, no-store');
    return context.json({
      expiresAt: new Date(Date.now() + expiresInSeconds * 1_000).toISOString(),
      filename: file.filename,
      mediaVersionId: file.versionId,
      url,
    });
  });

  app.get('/api/learning/courses/:slug/resources', async (context) => {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await requirePermission(context, auth, 'course:read-published');
    if (roleFor(session) !== 'student') {
      throw new AppError(
        'STUDENT_ROUTE_REQUIRED',
        'Student access is required',
        403,
        'authorization',
      );
    }
    const resource = await courseResourceBySlug(context.env.DB, context.req.param('slug'));
    const access = await resolveCourseAccess(context.env.DB, session.user.id, resource);
    if (!access.allowed) {
      throw new AppError('FILE_ACCESS_DENIED', access.reason, 403, 'authorization');
    }
    return context.json({ resources: await listProtectedFiles(context.env.DB, resource.id) });
  });
}
