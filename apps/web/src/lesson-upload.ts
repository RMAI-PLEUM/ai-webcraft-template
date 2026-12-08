import type { MediaDetailResponse, MediaPurpose } from '@lms/contracts';

export interface UploadReceipt {
  mediaId: string;
  versionId: string;
  objects: Array<{ id: string; purpose: MediaPurpose; contentType: string }>;
}
export interface VideoMetadata {
  durationSeconds: number;
  width: number;
  height: number;
}
export const PART_SIZE = 8 * 1024 * 1024;
export const MAX_DELIVERY_BYTES = 5 * 1024 ** 3;
export class UploadApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'UploadApiError';
  }
}

export async function uploadApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...init.headers },
  });
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: string; message?: string };
  } | null;
  if (!response.ok)
    throw new UploadApiError(
      body?.error?.message ?? 'ดำเนินการไม่สำเร็จ กรุณาลองอีกครั้ง',
      response.status,
    );
  if (!body)
    throw new UploadApiError(
      'ไม่ได้รับผลยืนยัน กรุณาตรวจรายการเดิมก่อนลองอีกครั้ง',
      response.status,
    );
  return body as T;
}

export async function createVideoUploadReceipt(
  input: { mediaId?: string; displayName?: string; originalFilename?: string },
  onAmbiguous: (value: boolean) => void,
): Promise<UploadReceipt> {
  try {
    const receipt = await uploadApi<UploadReceipt>(
      input.mediaId ? `/api/admin/media/${input.mediaId}/versions` : '/api/admin/media',
      {
        method: 'POST',
        body: JSON.stringify({
          contentType: 'video/mp4',
          resumeCompatible: false,
          ...(input.mediaId
            ? {}
            : {
                displayName: input.displayName,
                mediaType: 'VIDEO',
                originalFilename: input.originalFilename,
              }),
        }),
      },
    );
    if (
      !receipt?.mediaId ||
      !receipt.versionId ||
      !Array.isArray(receipt.objects) ||
      (input.mediaId && receipt.mediaId !== input.mediaId)
    )
      throw new Error('ไม่ได้รับข้อมูลยืนยันการสร้างรายการ กรุณาตรวจ Media Library');
    return receipt;
  } catch (error) {
    // A lost creation response may already have committed. Never blindly create again.
    onAmbiguous(
      !(error instanceof UploadApiError && [400, 401, 403, 404, 409, 429].includes(error.status)),
    );
    throw error;
  }
}

export async function reconcileVideoUploadReceipt(
  receipt: UploadReceipt,
  onAmbiguous: (value: boolean) => void,
): Promise<{ receipt: UploadReceipt; completedObjectIds: string[] }> {
  const detail = await uploadApi<MediaDetailResponse>(`/api/admin/media/${receipt.mediaId}`);
  const version = detail.versions.find((entry) => entry.id === receipt.versionId);
  if (!version) throw new Error('ไม่พบรายการอัปโหลดเดิม กรุณาตรวจ Media Library');
  if (version.objects.some((object) => object.status === 'FAILED')) {
    // Failed keys are immutable. Retry keeps Media identity but gets fresh version/object keys.
    const replacement = await createVideoUploadReceipt({ mediaId: receipt.mediaId }, onAmbiguous);
    if (replacement.versionId === receipt.versionId) {
      onAmbiguous(true);
      throw new Error('ไม่ได้รับเวอร์ชันใหม่ กรุณาตรวจ Media Library');
    }
    return { receipt: replacement, completedObjectIds: [] };
  }
  return {
    receipt,
    completedObjectIds: version.objects
      .filter((object) => object.status === 'READY' || object.status === 'ACTIVE')
      .map((object) => object.id),
  };
}

export function validateVideoFile(file: File): void {
  if (!file.size || file.type !== 'video/mp4')
    throw new Error('เลือกไฟล์ MP4 ที่มีข้อมูลและพร้อมเล่น');
  if (file.size > MAX_DELIVERY_BYTES)
    throw new Error('ไฟล์สำหรับเล่นต้องไม่เกิน 5 GiB กรุณาลดขนาด MP4 ก่อนอัปโหลด');
}

export function readVideoMetadata(file: File): Promise<VideoMetadata> {
  validateVideoFile(file);
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    const timer = window.setTimeout(
      () => finish(new Error('อ่านไฟล์ไม่ได้ กรุณาเลือก MP4 ที่พร้อมเล่น')),
      15_000,
    );
    const finish = (error?: Error) => {
      window.clearTimeout(timer);
      const metadata = {
        durationSeconds: video.duration,
        width: video.videoWidth,
        height: video.videoHeight,
      };
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      if (
        error ||
        !Number.isFinite(metadata.durationSeconds) ||
        metadata.durationSeconds <= 0 ||
        !metadata.width ||
        !metadata.height
      )
        reject(error ?? new Error('ไฟล์ไม่มีข้อมูลวิดีโอที่พร้อมเล่น'));
      else resolve(metadata);
    };
    video.preload = 'metadata';
    video.onloadedmetadata = () => finish();
    video.onerror = () => finish(new Error('เบราว์เซอร์นี้อ่านวิดีโอไม่ได้'));
    video.src = url;
  });
}

/** Provider URLs never receive credentials. Relative Next grants use same-origin session auth. */
export function putUploadBytes(
  url: string,
  body: Blob,
  contentType: string,
  signal: AbortSignal,
  onBytes: (bytes: number) => void,
): Promise<string | null> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const cleanup = () => signal.removeEventListener('abort', abort);
    xhr.open('PUT', url);
    xhr.withCredentials = false;
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.upload.onprogress = (event) => onBytes(Math.min(body.size, event.loaded));
    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.getResponseHeader('etag'));
      else reject(new Error('ส่งไฟล์ไม่สำเร็จ กรุณาลองอีกครั้ง'));
    };
    xhr.onerror = () => {
      cleanup();
      reject(new Error('การเชื่อมต่อขัดข้อง กรุณาลองอีกครั้ง'));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('ยกเลิกการอัปโหลด', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(body);
  });
}

export async function uploadVideoObject(
  object: UploadReceipt['objects'][number],
  file: File,
  metadata: Partial<VideoMetadata>,
  signal: AbortSignal,
  onBytes: (bytes: number) => void,
): Promise<void> {
  signal.throwIfAborted();
  const multipart = object.purpose === 'MASTER';
  // Do not abort a session-creation request: its response is needed to safely clean up.
  const session = await uploadApi<UploadSessionGrant>(
    `/api/admin/media/objects/${object.id}/uploads`,
    {
      method: 'POST',
      body: JSON.stringify({
        expectedSizeBytes: file.size,
        uploadType: multipart ? 'MULTIPART' : 'DIRECT',
      }),
    },
  );
  return uploadGrantedObject(session, file, metadata, signal, onBytes, multipart);
}

export interface UploadSessionGrant {
  uploadSessionId: string;
  url?: string;
  contentType: string;
  uploadType?: 'DIRECT' | 'MULTIPART';
}

export async function uploadGrantedObject(
  session: UploadSessionGrant,
  file: Blob,
  metadata: Partial<VideoMetadata>,
  signal: AbortSignal,
  onBytes: (bytes: number) => void,
  requestedMultipart = false,
): Promise<void> {
  const multipart = session.uploadType === 'MULTIPART' || requestedMultipart;
  try {
    signal.throwIfAborted();
    const parts: Array<{ etag: string; partNumber: number; sizeBytes: number }> = [];
    if (multipart) {
      for (let start = 0, partNumber = 1; start < file.size; start += PART_SIZE, partNumber++) {
        const part = file.slice(start, Math.min(start + PART_SIZE, file.size));
        const grant = await uploadApi<{ url: string; contentType: string }>(
          `/api/admin/media/uploads/${session.uploadSessionId}/parts`,
          { method: 'POST', body: JSON.stringify({ partNumber }), signal },
        );
        const etag = await putUploadBytes(grant.url, part, grant.contentType, signal, (bytes) =>
          onBytes(start + bytes),
        );
        if (!etag) throw new Error('ผู้ให้บริการไม่ส่งหลักฐานการรับไฟล์ กรุณาลองอีกครั้ง');
        parts.push({ etag: etag.replace(/^"|"$/g, ''), partNumber, sizeBytes: part.size });
      }
    } else {
      if (!session.url) throw new Error('ยังไม่พร้อมรับไฟล์ กรุณาลองอีกครั้ง');
      await putUploadBytes(session.url, file, session.contentType, signal, onBytes);
    }
    signal.throwIfAborted();
    // Completion is not cancelled mid-request: never abandon an ambiguous finalization.
    await uploadApi(`/api/admin/media/uploads/${session.uploadSessionId}/complete`, {
      method: 'POST',
      body: JSON.stringify({ metadata, parts }),
    });
    onBytes(file.size);
  } catch (error) {
    await uploadApi(`/api/admin/media/uploads/${session.uploadSessionId}/abort`, {
      method: 'POST',
      body: '{}',
    }).catch(() => undefined);
    throw error;
  }
}

export function uploadPercent(uploaded: number, total: number): number {
  return total > 0 ? Math.min(100, Math.max(0, Math.floor((uploaded / total) * 100))) : 0;
}
