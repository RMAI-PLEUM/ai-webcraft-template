import type { AppContext, AuthSession } from '../auth/routes';
import { AppError } from '../errors';
import type { Bindings } from '../types';
import { getUploadSession, touchUploadSession } from './repository';

export const NEXT_UPLOAD_PART_BYTES = 8 * 1024 * 1024;
const maximumBytes = 5 * 1024 ** 3;

/**
 * Browser uploads stream through the Worker into the bound R2 buckets, so no extra S3
 * credential or public bucket is needed. Enabled when all three media buckets are bound.
 */
export function nextBoundUploads(env: Bindings): boolean {
  return Boolean(env.MEDIA_MASTER && env.MEDIA_DELIVERY && env.MEDIA_FILES);
}

export function requireNextUploadOrigin(context: AppContext): void {
  if (context.req.header('Origin') !== context.env.PUBLIC_APP_URL)
    throw new AppError('ORIGIN_DENIED', 'ต้องอัปโหลดจากเว็บไซต์นี้', 403, 'authorization');
}

export function nextUploadSize(size: number | null): number {
  if (size === null || !Number.isSafeInteger(size) || size <= 0 || size > maximumBytes)
    throw new AppError('UPLOAD_SIZE_INVALID', 'ไฟล์ต้องมีขนาดไม่เกิน 5 GiB', 400, 'validation');
  return size;
}

export function nextUploadUrl(sessionId: string, part?: number): string {
  const base = `/api/admin/media/uploads/${encodeURIComponent(sessionId)}/bytes`;
  return part === undefined ? base : `${base}/${part}`;
}

async function boundedBytes(request: Request, expected: number): Promise<Uint8Array> {
  const declared = request.headers.get('content-length');
  if (
    expected < 1 ||
    expected > NEXT_UPLOAD_PART_BYTES ||
    (declared !== null && Number(declared) !== expected)
  )
    throw new AppError('UPLOAD_SIZE_MISMATCH', 'ขนาดไฟล์ไม่ตรงกับรายการอัปโหลด', 400, 'validation');
  const reader = request.body?.getReader();
  if (!reader) throw new AppError('UPLOAD_BODY_REQUIRED', 'ไม่พบไฟล์', 400, 'validation');
  const result = new Uint8Array(expected);
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > expected)
        throw new AppError('UPLOAD_SIZE_MISMATCH', 'ไฟล์มีขนาดเกินที่กำหนด', 400, 'validation');
      result.set(value, offset);
      offset += value.length;
    }
    if (offset !== expected)
      throw new AppError(
        'UPLOAD_SIZE_MISMATCH',
        'รับไฟล์ไม่ครบ กรุณาลองอีกครั้ง',
        400,
        'validation',
      );
    return result;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function putNextUpload(
  context: AppContext,
  actor: AuthSession,
  resolveBucket: (name: string) => R2Bucket,
) {
  requireNextUploadOrigin(context);
  const sessionId = context.req.param('uploadSessionId');
  if (!sessionId)
    throw new AppError('UPLOAD_SESSION_REQUIRED', 'ไม่พบรายการอัปโหลด', 400, 'validation');
  const session = await getUploadSession(context.env.DB, sessionId, actor.user.id);
  if (
    !['CREATED', 'UPLOADING'].includes(session.status) ||
    !Number.isFinite(Date.parse(session.expiresAt)) ||
    Date.parse(session.expiresAt) <= Date.now()
  )
    throw new AppError(
      'UPLOAD_SESSION_INACTIVE',
      'รายการอัปโหลดหมดอายุหรือสิ้นสุดแล้ว',
      409,
      'invariant',
    );
  if (context.req.header('Content-Type') !== session.contentType)
    throw new AppError(
      'UPLOAD_CONTENT_TYPE_MISMATCH',
      'ชนิดไฟล์ไม่ตรงกับรายการ',
      400,
      'validation',
    );
  const total = nextUploadSize(session.expectedSizeBytes);
  const rawPart = context.req.param('partNumber');
  const part = rawPart === undefined ? null : Number(rawPart);
  let expected = total;
  if (session.uploadType === 'MULTIPART') {
    if (
      !session.providerUploadId ||
      part === null ||
      !/^[1-9]\d*$/.test(rawPart!) ||
      !Number.isInteger(part) ||
      part > Math.ceil(total / NEXT_UPLOAD_PART_BYTES)
    )
      throw new AppError('INVALID_UPLOAD_PART', 'ส่วนของไฟล์ไม่ถูกต้อง', 400, 'validation');
    expected = Math.min(NEXT_UPLOAD_PART_BYTES, total - (part - 1) * NEXT_UPLOAD_PART_BYTES);
  } else if (part !== null) {
    throw new AppError('INVALID_UPLOAD_PART', 'รายการนี้ไม่ใช่ multipart', 400, 'validation');
  }
  const bucket = resolveBucket(session.bucket);
  const bytes = await boundedBytes(context.req.raw, expected);
  await touchUploadSession(context.env.DB, session.uploadSessionId, actor.user.id);
  const etag =
    session.uploadType === 'MULTIPART'
      ? (
          await bucket
            .resumeMultipartUpload(session.key, session.providerUploadId!)
            .uploadPart(part!, bytes)
        ).etag
      : (
          await bucket.put(session.key, bytes, {
            httpMetadata: { contentType: session.contentType },
          })
        )?.etag;
  if (!etag)
    throw new AppError('UPLOAD_NOT_CONFIRMED', 'ยังไม่ได้รับผลยืนยันการอัปโหลด', 503, 'dependency');
  context.header('ETag', `"${etag.replaceAll('"', '')}"`);
  context.header('Cache-Control', 'private, no-store');
  return context.body(null, 204);
}
