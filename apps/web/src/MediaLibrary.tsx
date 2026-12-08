import { shop } from '@lms/shop';
import type {
  MediaDetailResponse,
  MediaLibraryItem,
  MediaLibraryResponse,
  MediaOperationalMetrics,
  MediaPurpose,
  MediaType,
  VideoPlaybackGrant,
} from '@lms/contracts';
import { useEffect, useState } from 'react';
import { uploadGrantedObject, type UploadSessionGrant } from './lesson-upload';
import { ShopBrand } from './ShopBrand';
import { ThemeToggle } from './Theme';
import './media-library.css';

const multipartPartSize = 8 * 1024 * 1024;
type Notice = { kind: 'error' | 'success'; text: string } | null;
interface QualityLinks {
  primaryHeight: number | null;
  renditions: Array<{ height: number; mediaId: string; name: string; status: string }>;
}
type Filter = 'ALL' | 'ACTIVE' | 'ARCHIVED' | 'FAILED' | 'READY' | 'UNUSED' | 'UPLOADING';
const filterLabels: Record<Filter, string> = {
  ALL: 'ทั้งหมด',
  ACTIVE: 'ใช้งานอยู่',
  ARCHIVED: 'เก็บถาวร',
  FAILED: 'ไม่สำเร็จ',
  READY: 'พร้อมใช้งาน',
  UNUSED: 'ยังไม่ใช้งาน',
  UPLOADING: 'กำลังอัปโหลด',
};

interface CreatedVersion {
  mediaId: string;
  objects: Array<{ contentType: string; id: string; purpose: MediaPurpose }>;
  versionId: string;
  versionNumber: number;
}

interface FileMetadata {
  audioCodec?: string;
  durationSeconds?: number;
  height?: number;
  videoCodec?: string;
  width?: number;
}

async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', 'content-type': 'application/json', ...init.headers },
  });
  const body = (await response.json().catch(() => null)) as
    (T & { error?: { message?: string } }) | null;
  if (!response.ok) {
    throw new Error(body?.error?.message ?? `Request failed with ${response.status}`);
  }
  return body as T;
}

export function multipartPartCount(size: number): number {
  return Math.ceil(size / multipartPartSize);
}

export function normalizeMultipartEtag(etag: string): string {
  const trimmed = etag.trim();
  return trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
}

function validateFile(file: File | null, mediaType: MediaType, label: string): File {
  if (!file || file.size <= 0) throw new Error(`Choose a non-empty ${label} first.`);
  if (mediaType === 'VIDEO' && file.type !== 'video/mp4') {
    throw new Error(`${label} must be an MP4 video.`);
  }
  return file;
}

function browserMetadata(file: File, mediaType: MediaType): Promise<FileMetadata> {
  if (mediaType === 'FILE') return Promise.resolve({});
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const element = document.createElement(mediaType === 'VIDEO' ? 'video' : 'img');
    const finish = (metadata: FileMetadata) => {
      URL.revokeObjectURL(url);
      resolve(metadata);
    };
    element.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The browser could not read media metadata.'));
    };
    if (element instanceof HTMLVideoElement) {
      element.preload = 'metadata';
      element.onloadedmetadata = () =>
        finish({
          durationSeconds: element.duration,
          height: element.videoHeight,
          width: element.videoWidth,
        });
      element.src = url;
    } else {
      element.onload = () => finish({ height: element.naturalHeight, width: element.naturalWidth });
      element.src = url;
    }
  });
}

async function uploadDirect(objectId: string, file: File, metadata: FileMetadata): Promise<void> {
  const grant = await apiJson<UploadSessionGrant>(`/api/admin/media/objects/${objectId}/uploads`, {
    body: JSON.stringify({ expectedSizeBytes: file.size, uploadType: 'DIRECT' }),
    method: 'POST',
  });
  await uploadGrantedObject(grant, file, metadata, new AbortController().signal, () => undefined);
}

async function uploadMultipart(
  objectId: string,
  file: File,
  metadata: FileMetadata,
  onProgress: (percent: number) => void,
): Promise<void> {
  const session = await apiJson<{ uploadSessionId: string }>(
    `/api/admin/media/objects/${objectId}/uploads`,
    {
      body: JSON.stringify({ expectedSizeBytes: file.size, uploadType: 'MULTIPART' }),
      method: 'POST',
    },
  );
  try {
    const parts: Array<{ etag: string; partNumber: number; sizeBytes: number }> = [];
    const count = multipartPartCount(file.size);
    for (let partNumber = 1; partNumber <= count; partNumber += 1) {
      const start = (partNumber - 1) * multipartPartSize;
      const end = Math.min(file.size, start + multipartPartSize);
      const grant = await apiJson<{ contentType: string; url: string }>(
        `/api/admin/media/uploads/${session.uploadSessionId}/parts`,
        { body: JSON.stringify({ partNumber }), method: 'POST' },
      );
      const response = await fetch(grant.url, {
        body: file.slice(start, end),
        headers: { 'Content-Type': grant.contentType },
        method: 'PUT',
      });
      if (!response.ok) throw new Error(`R2 part ${partNumber} failed with ${response.status}`);
      const etag = response.headers.get('etag');
      if (!etag) throw new Error(`R2 part ${partNumber} did not return an ETag`);
      parts.push({ etag: normalizeMultipartEtag(etag), partNumber, sizeBytes: end - start });
      onProgress(Math.round((end / file.size) * 100));
    }
    await apiJson(`/api/admin/media/uploads/${session.uploadSessionId}/complete`, {
      body: JSON.stringify({ metadata, parts }),
      method: 'POST',
    });
  } catch (error) {
    await apiJson(`/api/admin/media/uploads/${session.uploadSessionId}/abort`, {
      body: '{}',
      method: 'POST',
    }).catch(() => undefined);
    throw error;
  }
}

function bytesLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

export function MediaLibrary({ onBack }: { onBack: () => void }) {
  const [items, setItems] = useState<MediaLibraryItem[]>([]);
  const [metrics, setMetrics] = useState<MediaOperationalMetrics | null>(null);
  const [detail, setDetail] = useState<MediaDetailResponse | null>(null);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [mode, setMode] = useState<'CREATE' | 'REPLACE'>('CREATE');
  const [replacementMediaId, setReplacementMediaId] = useState('');
  const [mediaType, setMediaType] = useState<MediaType>('VIDEO');
  const [displayName, setDisplayName] = useState('');
  const [masterFile, setMasterFile] = useState<File | null>(null);
  const [deliveryFile, setDeliveryFile] = useState<File | null>(null);
  const [primaryFile, setPrimaryFile] = useState<File | null>(null);
  const [resumeCompatible, setResumeCompatible] = useState(false);
  const [activation, setActivation] = useState<{ mediaId: string; versionId: string } | null>(null);
  const [activationReason, setActivationReason] = useState('Activate reviewed Media Version.');
  const [typedConfirmation, setTypedConfirmation] = useState('');
  const [preview, setPreview] = useState<VideoPlaybackGrant | null>(null);
  const [qualityLinks, setQualityLinks] = useState<QualityLinks | null>(null);
  const [qualityCandidateId, setQualityCandidateId] = useState('');

  async function reload() {
    const suffix = filter === 'ALL' ? '' : `?status=${filter}`;
    const [library, nextMetrics] = await Promise.all([
      apiJson<MediaLibraryResponse>(`/api/admin/media${suffix}`),
      apiJson<MediaOperationalMetrics>('/api/admin/media/metrics'),
    ]);
    setItems(library.media);
    setMetrics(nextMetrics);
  }

  useEffect(() => {
    let cancelled = false;
    const suffix = filter === 'ALL' ? '' : `?status=${filter}`;
    void Promise.all([
      apiJson<MediaLibraryResponse>(`/api/admin/media${suffix}`),
      apiJson<MediaOperationalMetrics>('/api/admin/media/metrics'),
    ])
      .then(([library, nextMetrics]) => {
        if (cancelled) return;
        setItems(library.media);
        setMetrics(nextMetrics);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setNotice({
          kind: 'error',
          text: error instanceof Error ? error.message : 'Media Library could not be loaded.',
        });
      });
    return () => {
      cancelled = true;
    };
  }, [filter]);

  async function openDetail(mediaId: string) {
    try {
      const nextDetail = await apiJson<MediaDetailResponse>(`/api/admin/media/${mediaId}`);
      setDetail(nextDetail);
      setQualityLinks(
        nextDetail.item.mediaType === 'VIDEO' && nextDetail.item.status === 'ACTIVE'
          ? await apiJson<QualityLinks>(`/api/admin/media/${mediaId}/qualities`)
          : null,
      );
      setQualityCandidateId('');
      setPreview(null);
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Media details could not be loaded.',
      });
    }
  }

  async function attachQuality() {
    if (!detail || !qualityCandidateId) return;
    try {
      setBusy(true);
      await apiJson(`/api/admin/media/${detail.item.id}/qualities`, {
        method: 'POST',
        body: JSON.stringify({ renditionMediaId: qualityCandidateId }),
      });
      setQualityLinks(await apiJson<QualityLinks>(`/api/admin/media/${detail.item.id}/qualities`));
      setQualityCandidateId('');
      setNotice({ kind: 'success', text: 'เพิ่มความละเอียดที่ผ่านการตรวจแล้ว' });
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'เพิ่มความละเอียดไม่สำเร็จ',
      });
    } finally {
      setBusy(false);
    }
  }

  async function detachQuality(renditionMediaId: string) {
    if (!detail) return;
    try {
      setBusy(true);
      await apiJson(
        `/api/admin/media/${detail.item.id}/qualities/${encodeURIComponent(renditionMediaId)}`,
        { method: 'DELETE' },
      );
      setQualityLinks(await apiJson<QualityLinks>(`/api/admin/media/${detail.item.id}/qualities`));
      setNotice({ kind: 'success', text: 'นำระดับนี้ออกจากเมนูแล้ว ไฟล์ต้นฉบับยังอยู่' });
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'นำระดับนี้ออกไม่สำเร็จ',
      });
    } finally {
      setBusy(false);
    }
  }

  async function createOrReplace() {
    try {
      setBusy(true);
      setProgress(0);
      setNotice(null);
      const selectedType =
        mode === 'REPLACE'
          ? items.find((item) => item.id === replacementMediaId)?.mediaType
          : mediaType;
      if (!selectedType) throw new Error('Choose Media to replace.');

      let source: File;
      let delivery: File | null = null;
      if (selectedType === 'VIDEO') {
        source = validateFile(masterFile, selectedType, 'Master MP4');
        delivery = validateFile(deliveryFile, selectedType, 'optimized Delivery MP4');
      } else {
        source = validateFile(
          primaryFile,
          selectedType,
          selectedType === 'FILE' ? 'file' : 'image',
        );
      }
      const contentType =
        selectedType === 'VIDEO' ? 'video/mp4' : source.type || 'application/octet-stream';
      const path =
        mode === 'REPLACE' ? `/api/admin/media/${replacementMediaId}/versions` : '/api/admin/media';
      const created = await apiJson<CreatedVersion>(path, {
        body: JSON.stringify(
          mode === 'REPLACE'
            ? { contentType, resumeCompatible }
            : {
                contentType,
                displayName,
                mediaType: selectedType,
                originalFilename: source.name,
                resumeCompatible,
              },
        ),
        method: 'POST',
      });

      if (selectedType === 'VIDEO' && delivery) {
        const master = created.objects.find((object) => object.purpose === 'MASTER');
        const deliveryObject = created.objects.find((object) => object.purpose === 'DELIVERY');
        if (!master || !deliveryObject) throw new Error('Video object contract is incomplete.');
        const metadata = await browserMetadata(delivery, selectedType);
        await uploadMultipart(master.id, source, {}, (percent) => setProgress(percent / 2));
        await uploadDirect(deliveryObject.id, delivery, metadata);
        setProgress(100);
      } else {
        const object = created.objects[0];
        if (!object) throw new Error('Media object contract is incomplete.');
        await uploadDirect(object.id, source, await browserMetadata(source, selectedType));
        setProgress(100);
      }

      setNotice({
        kind: 'success',
        text: `Version ${created.versionNumber} is validated and ready for preview. Activate it when reviewed.`,
      });
      await reload();
      await openDetail(created.mediaId);
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Media upload failed.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function activateVersion() {
    if (!activation || typedConfirmation !== 'ACTIVATE MEDIA VERSION') return;
    try {
      setBusy(true);
      await apiJson(
        `/api/admin/media/${activation.mediaId}/versions/${activation.versionId}/activate`,
        {
          body: JSON.stringify({
            reason: activationReason,
            typedConfirmation,
          }),
          method: 'POST',
        },
      );
      setNotice({ kind: 'success', text: 'The reviewed Media Version is now active.' });
      setActivation(null);
      setTypedConfirmation('');
      await reload();
      await openDetail(activation.mediaId);
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Media Version could not be activated.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function previewVideo(mediaId: string) {
    try {
      setPreview(await apiJson<VideoPlaybackGrant>(`/api/admin/media/${mediaId}/preview`));
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Preview could not be authorized.',
      });
    }
  }

  const filters: Filter[] = ['ALL', 'ACTIVE', 'READY', 'UPLOADING', 'UNUSED', 'FAILED', 'ARCHIVED'];
  const replacementItems = items.filter((item) => item.status !== 'ARCHIVED');

  return (
    <main className="media-library-shell media-library-page">
      <header className="studio-topbar">
        <ShopBrand />
        <div className="media-header-actions">
          <button className="secondary-button" onClick={onBack}>
            กลับหน้าจัดการ
          </button>
          <ThemeToggle />
        </div>
      </header>

      <div className="media-library-layout">
        <section className="media-library-main" aria-labelledby="media-library-title">
          <p className="eyebrow">{shop.shopName} · จัดการสื่อ</p>
          <h1 id="media-library-title">คลังสื่อ</h1>
          <p className="media-library-intro">
            จัดการรูปภาพ วิดีโอ และเอกสารในที่เดียว การเปลี่ยนไฟล์จะสร้างเวอร์ชันใหม่
            โดยเก็บไฟล์ไว้ในพื้นที่ส่วนตัว
          </p>

          {notice && (
            <div
              className={`notice ${notice.kind}`}
              role={notice.kind === 'error' ? 'alert' : 'status'}
            >
              {notice.text}
            </div>
          )}

          {metrics && (
            <section className="media-metrics" aria-label="Media operations summary">
              <div>
                <strong>{metrics.objectCount}</strong>
                <span>ไฟล์ทั้งหมด</span>
              </div>
              <div>
                <strong>{bytesLabel(metrics.masterBytes)}</strong>
                <span>พื้นที่ไฟล์ต้นฉบับ</span>
              </div>
              <div>
                <strong>{bytesLabel(metrics.deliveryBytes)}</strong>
                <span>พื้นที่ไฟล์รับชม</span>
              </div>
              <div>
                <strong>{metrics.orphanMultipartUploads}</strong>
                <span>งานแบ่งไฟล์ค้าง</span>
              </div>
              <div>
                <strong>{metrics.uploadAttempts}</strong>
                <span>ครั้งที่อัปโหลด</span>
              </div>
              <div>
                <strong>{metrics.failedUploadAttempts}</strong>
                <span>อัปโหลดไม่สำเร็จ</span>
              </div>
              <div>
                <strong>{metrics.playbackAuthorizations}</strong>
                <span>การอนุญาตรับชม</span>
              </div>
              <div>
                <strong>{metrics.protectedFileDownloads}</strong>
                <span>การอนุญาตดาวน์โหลด</span>
              </div>
            </section>
          )}

          <div className="media-filter-bar" aria-label="Filter Media Library">
            {filters.map((value) => (
              <button
                aria-pressed={filter === value}
                className={filter === value ? 'is-selected' : ''}
                key={value}
                onClick={() => setFilter(value)}
              >
                {filterLabels[value]}
              </button>
            ))}
          </div>

          <div className="media-table-wrap">
            <table className="media-table">
              <thead>
                <tr>
                  <th>สื่อ</th>
                  <th>ประเภท</th>
                  <th>สถานะ</th>
                  <th>เวอร์ชัน</th>
                  <th>การใช้งาน</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td data-label="สื่อ">
                      <strong>{item.displayName}</strong>
                      <small>{item.originalFilename ?? 'No source label'}</small>
                    </td>
                    <td data-label="ประเภท">{item.mediaType}</td>
                    <td data-label="สถานะ">
                      <span className={`status-chip ${item.status.toLowerCase()}`}>
                        {item.status}
                      </span>
                    </td>
                    <td data-label="เวอร์ชัน">{item.versionCount}</td>
                    <td data-label="การใช้งาน">{item.referenceCount}</td>
                    <td data-label="จัดการ">
                      <button className="secondary-button" onClick={() => void openDetail(item.id)}>
                        ดูรายละเอียด
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {items.length === 0 && <p className="muted-panel">ไม่พบสื่อในหมวดนี้</p>}
          </div>

          {detail && (
            <section className="media-detail" aria-labelledby="media-detail-title">
              <div className="media-detail-heading">
                <div>
                  <p className="eyebrow">รายละเอียดสื่อ</p>
                  <h2 id="media-detail-title">{detail.item.displayName}</h2>
                </div>
                {detail.item.mediaType === 'VIDEO' && detail.item.status === 'ACTIVE' && (
                  <button
                    className="secondary-button"
                    onClick={() => void previewVideo(detail.item.id)}
                  >
                    ดูตัวอย่างวิดีโอ
                  </button>
                )}
              </div>
              {preview && (
                <video className="media-preview-video" controls playsInline src={preview.url} />
              )}
              {qualityLinks && (
                <section className="media-quality-panel" aria-label="จัดการความละเอียดวิดีโอ">
                  <h3>ความละเอียดวิดีโอ</h3>
                  <p>
                    ไฟล์หลัก{' '}
                    {qualityLinks.primaryHeight
                      ? `${qualityLinks.primaryHeight}p`
                      : 'ยังไม่มีขนาดภาพ'}{' '}
                    · สร้าง MP4 ระดับต่ำกว่าด้วย FFmpeg
                    แล้วอัปโหลดเป็นวิดีโอใหม่ในคลังสื่อก่อนผูกที่นี่
                  </p>
                  <ul>
                    {qualityLinks.renditions.map((quality) => (
                      <li key={quality.mediaId}>
                        <span>
                          {quality.height}p · {quality.name} · {quality.status}
                        </span>
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={busy}
                          onClick={() => void detachQuality(quality.mediaId)}
                        >
                          นำออกจากเมนู
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div className="media-quality-actions">
                    <label>
                      เลือกไฟล์ความละเอียดต่ำกว่า
                      <select
                        value={qualityCandidateId}
                        onChange={(event) => setQualityCandidateId(event.target.value)}
                        disabled={busy}
                      >
                        <option value="">เลือกวิดีโอที่อัปโหลดและเปิดใช้งานแล้ว</option>
                        {items
                          .filter(
                            (item) =>
                              item.mediaType === 'VIDEO' &&
                              item.status === 'ACTIVE' &&
                              item.id !== detail.item.id &&
                              !qualityLinks.renditions.some(
                                (quality) => quality.mediaId === item.id,
                              ),
                          )
                          .map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.displayName}
                            </option>
                          ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="primary-button"
                      disabled={busy || !qualityCandidateId}
                      onClick={() => void attachQuality()}
                    >
                      เพิ่มความละเอียด
                    </button>
                  </div>
                </section>
              )}
              <div className="media-version-list">
                {detail.versions.map((version) => (
                  <article key={version.id}>
                    <div>
                      <strong>Version {version.versionNumber}</strong>
                      <span className={`status-chip ${version.status.toLowerCase()}`}>
                        {version.status}
                      </span>
                    </div>
                    <p>
                      {version.durationSeconds
                        ? `${Math.round(version.durationSeconds)} sec · `
                        : ''}
                      {version.width && version.height
                        ? `${version.width}×${version.height} · `
                        : ''}
                      {version.resumeCompatible
                        ? 'Resume compatible'
                        : 'Starts at 0 after replacement'}
                    </p>
                    <ul>
                      {version.objects.map((object) => (
                        <li key={object.id}>
                          {object.purpose} · {object.status} ·{' '}
                          {object.sizeBytes ? bytesLabel(object.sizeBytes) : 'awaiting upload'}
                        </li>
                      ))}
                    </ul>
                    {version.status === 'READY' && (
                      <button
                        className="primary-button"
                        onClick={() =>
                          setActivation({ mediaId: detail.item.id, versionId: version.id })
                        }
                      >
                        Review & activate
                      </button>
                    )}
                  </article>
                ))}
              </div>
            </section>
          )}
        </section>

        <aside className="media-create-panel" aria-labelledby="media-upload-title">
          <p className="eyebrow">อัปโหลดสื่อ</p>
          <h2 id="media-upload-title">เพิ่มไฟล์หรือเวอร์ชันใหม่</h2>
          <div className="media-mode-switch" aria-label="Upload mode">
            <button aria-pressed={mode === 'CREATE'} onClick={() => setMode('CREATE')}>
              เพิ่มสื่อใหม่
            </button>
            <button aria-pressed={mode === 'REPLACE'} onClick={() => setMode('REPLACE')}>
              เพิ่มเวอร์ชัน
            </button>
          </div>
          {mode === 'CREATE' ? (
            <>
              <label>
                <span>ชื่อสื่อ</span>
                <input
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </label>
              <label>
                <span>ประเภทสื่อ</span>
                <select
                  value={mediaType}
                  onChange={(event) => setMediaType(event.target.value as MediaType)}
                >
                  <option value="VIDEO">วิดีโอ</option>
                  <option value="IMAGE">รูปภาพ</option>
                  <option value="FILE">เอกสารส่วนตัว</option>
                </select>
              </label>
            </>
          ) : (
            <label>
              <span>สื่อที่ต้องการเพิ่มเวอร์ชัน</span>
              <select
                value={replacementMediaId}
                onChange={(event) => setReplacementMediaId(event.target.value)}
              >
                <option value="">เลือกสื่อ</option>
                {replacementItems.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.displayName}
                  </option>
                ))}
              </select>
            </label>
          )}

          {(mode === 'CREATE'
            ? mediaType
            : items.find((item) => item.id === replacementMediaId)?.mediaType) === 'VIDEO' ? (
            <>
              <label>
                <span>วิดีโอต้นฉบับ MP4</span>
                <input
                  accept="video/mp4,.mp4"
                  disabled={busy}
                  onChange={(event) => setMasterFile(event.target.files?.[0] ?? null)}
                  type="file"
                />
              </label>
              <label>
                <span>วิดีโอสำหรับรับชม MP4</span>
                <input
                  accept="video/mp4,.mp4"
                  disabled={busy}
                  onChange={(event) => setDeliveryFile(event.target.files?.[0] ?? null)}
                  type="file"
                />
              </label>
              {mode === 'REPLACE' && (
                <label className="media-check">
                  <input
                    checked={resumeCompatible}
                    onChange={(event) => setResumeCompatible(event.target.checked)}
                    type="checkbox"
                  />
                  <span>
                    <strong>Resume compatible</strong>
                    <small>Off by default. Enable only after explicit content review.</small>
                  </span>
                </label>
              )}
            </>
          ) : (
            <label>
              <span>{mediaType === 'IMAGE' ? 'Image' : 'Protected file'}</span>
              <input
                disabled={busy}
                onChange={(event) => setPrimaryFile(event.target.files?.[0] ?? null)}
                type="file"
              />
            </label>
          )}
          {busy && (
            <p className="upload-progress" aria-live="polite">
              อัปโหลดแล้ว {Math.round(progress)}%
            </p>
          )}
          <button className="primary-button" disabled={busy} onClick={() => void createOrReplace()}>
            {busy ? 'กำลังอัปโหลด…' : 'สร้างและอัปโหลด'}
          </button>
          <p className="media-security-note">
            Permanent R2 credentials never enter this browser. Signed operations are scoped to one
            object and expire.
          </p>
        </aside>
      </div>

      {activation && (
        <button
          className="modal-scrim"
          aria-label="Close activation dialog"
          onClick={() => setActivation(null)}
        />
      )}
      {activation && (
        <section
          className="confirm-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="activate-version-title"
        >
          <p className="eyebrow">Immutable replacement</p>
          <h2 id="activate-version-title">Activate this Media Version?</h2>
          <p>
            The previous Delivery remains retained for at least 30 days. Lesson identity and
            completion are unchanged.
          </p>
          <label>
            <span className="field-label">Reason</span>
            <textarea
              rows={3}
              value={activationReason}
              onChange={(event) => setActivationReason(event.target.value)}
            />
          </label>
          <label>
            <span className="field-label">Type ACTIVATE MEDIA VERSION</span>
            <input
              value={typedConfirmation}
              onChange={(event) => setTypedConfirmation(event.target.value)}
            />
          </label>
          <div className="dialog-actions">
            <button className="secondary-button" onClick={() => setActivation(null)}>
              Cancel
            </button>
            <button
              className="primary-button"
              disabled={
                typedConfirmation !== 'ACTIVATE MEDIA VERSION' ||
                activationReason.trim().length < 10 ||
                busy
              }
              onClick={() => void activateVersion()}
            >
              Activate version
            </button>
          </div>
        </section>
      )}
    </main>
  );
}
