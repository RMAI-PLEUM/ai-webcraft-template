import { useEffect, useRef, useState } from 'react';
import type { MediaDetailResponse } from '@lms/contracts';
import { RecentAuthPanel } from './RecentAuthPanel';
import {
  createVideoUploadReceipt,
  reconcileVideoUploadReceipt,
  uploadApi,
  uploadPercent,
  readVideoMetadata,
  uploadVideoObject,
  validateVideoFile,
  type UploadReceipt,
} from './lesson-upload';

export function InlineLessonVideo({
  lessonTitle,
  existingMediaId,
  previewOnly,
  unsaved,
  onBusyChange,
  onAttach,
}: {
  lessonTitle: string;
  existingMediaId: string | null;
  previewOnly: boolean;
  /** Attaching reloads the saved course, so it must wait until the draft has no unsaved edits. */
  unsaved: boolean;
  onBusyChange: (busy: boolean) => void;
  onAttach: (mediaId: string) => Promise<void>;
}) {
  const [delivery, setDelivery] = useState<File | null>(null);
  const [master, setMaster] = useState<File | null>(null);
  const [state, setState] = useState<
    'idle' | 'uploading' | 'ready' | 'attaching' | 'attached' | 'failed'
  >('idle');
  const [receipt, setReceipt] = useState<UploadReceipt | null>(null);
  const [percent, setPercent] = useState(0);
  const [message, setMessage] = useState('');
  const [ambiguous, setAmbiguous] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const completedRef = useRef(new Set<string>());
  const inFlightRef = useRef(false);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const busy = state === 'uploading' || state === 'attaching';

  useEffect(() => {
    onBusyChange(busy);
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    if (busy) window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [busy, onBusyChange]);
  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );
  useEffect(() => {
    const video = localVideoRef.current;
    if (!delivery || !video) return;
    const url = URL.createObjectURL(delivery);
    video.src = url;
    return () => {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };
  }, [delivery]);

  function choose(file: File | null) {
    if (busy || receipt || ambiguous) return;
    if (!file) return;
    try {
      validateVideoFile(file);
      setDelivery(file);
      setMessage('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'เลือกไฟล์ไม่ได้');
    }
  }
  async function upload() {
    if (!delivery || inFlightRef.current || ambiguous || previewOnly || unsaved) return;
    inFlightRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    setState('uploading');
    setMessage('กำลังอ่านข้อมูลวิดีโอ…');
    setPercent(0);
    let created = receipt;
    try {
      const metadata = await readVideoMetadata(delivery);
      controller.signal.throwIfAborted();
      if (!created) {
        created = await createVideoUploadReceipt(
          { displayName: lessonTitle, originalFilename: (master ?? delivery).name },
          setAmbiguous,
        );
        setReceipt(created);
      }
      const reconciled = await reconcileVideoUploadReceipt(created, setAmbiguous);
      created = reconciled.receipt;
      setReceipt(created);
      completedRef.current = new Set(reconciled.completedObjectIds);
      const source = master ?? delivery;
      const objects = created.objects.filter(
        (object) => object.purpose === 'MASTER' || object.purpose === 'DELIVERY',
      );
      if (objects.length !== 2) throw new Error('ข้อมูลการรับไฟล์ไม่ครบ กรุณาติดต่อผู้ดูแล');
      let finished = objects
        .filter((object) => completedRef.current.has(object.id))
        .reduce(
          (sum, object) => sum + (object.purpose === 'MASTER' ? source.size : delivery.size),
          0,
        );
      const total = source.size + delivery.size;
      for (const object of objects) {
        if (completedRef.current.has(object.id)) continue;
        setMessage(
          object.purpose === 'MASTER' ? 'กำลังเก็บต้นฉบับ…' : 'กำลังอัปโหลดไฟล์สำหรับเล่น…',
        );
        const file = object.purpose === 'MASTER' ? source : delivery;
        await uploadVideoObject(
          object,
          file,
          object.purpose === 'MASTER' ? {} : metadata,
          controller.signal,
          (bytes) => setPercent(uploadPercent(finished + bytes, total)),
        );
        completedRef.current.add(object.id);
        finished += file.size;
      }
      setPercent(100);
      setState('ready');
      setMessage('รับไฟล์ครบแล้ว พร้อมตรวจสอบก่อนแนบกับบทเรียน');
    } catch (error) {
      setState('failed');
      setMessage(
        controller.signal.aborted
          ? 'ยกเลิกอัปโหลดแล้ว ลองต่อจากรายการเดิมได้'
          : error instanceof Error
            ? error.message
            : 'อัปโหลดไม่สำเร็จ',
      );
    } finally {
      inFlightRef.current = false;
    }
  }
  async function attach() {
    if (!receipt || unsaved || inFlightRef.current || confirmation !== 'ACTIVATE MEDIA VERSION')
      return;
    inFlightRef.current = true;
    setState('attaching');
    try {
      const detail = await uploadApi<MediaDetailResponse>(`/api/admin/media/${receipt.mediaId}`);
      if (detail.item.activeVersionId !== receipt.versionId)
        await uploadApi(
          `/api/admin/media/${receipt.mediaId}/versions/${receipt.versionId}/activate`,
          {
            method: 'POST',
            body: JSON.stringify({
              reason: 'Owner reviewed inline lesson video upload before activation and attachment.',
              typedConfirmation: confirmation,
            }),
          },
        );
      await onAttach(receipt.mediaId);
      setState('attached');
      setMessage('แนบวิดีโอในบทเรียนแล้ว ตรวจสถานะการเผยแพร่คอร์สด้านบน');
    } catch (error) {
      setState('ready');
      setMessage(
        error instanceof Error ? error.message : 'ยังแนบวิดีโอไม่ได้ ยืนยันตัวตนแล้วลองอีกครั้ง',
      );
    } finally {
      inFlightRef.current = false;
    }
  }
  return (
    <section className="inline-video-upload" aria-labelledby="inline-video-heading">
      <div>
        <h3 id="inline-video-heading">วิดีโอของบทเรียน</h3>
        <p>
          {existingMediaId
            ? 'บทเรียนนี้มีวิดีโอแล้ว ไฟล์ใหม่จะไม่เขียนทับต้นฉบับเดิม'
            : 'เพิ่มวิดีโอได้ที่นี่ ไม่ต้องออกไปค้นหา Media ID'}
        </p>
      </div>
      {previewOnly ? (
        <p role="note">
          ข้อมูลตัวอย่างบนเครื่อง — อัปโหลดจริงได้เมื่อเข้า Course Studio บน staging
        </p>
      ) : (
        <>
          <RecentAuthPanel
            summaryLabel="ยืนยันตัวตนก่อนอัปโหลดหรือเปิดใช้วิดีโอ"
            onVerified={() => setMessage('ยืนยันตัวตนแล้ว กดรายการที่ต้องการอีกครั้ง')}
          />
          <label
            className="video-dropzone"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              choose(event.dataTransfer.files.item(0));
            }}
          >
            <span>ลาก MP4 มาวาง หรือเลือกไฟล์</span>
            <input
              type="file"
              accept="video/mp4"
              disabled={busy || !!receipt || ambiguous}
              onChange={(event) => choose(event.target.files?.item(0) ?? null)}
            />
            {delivery && (
              <strong>
                {delivery.name} · {(delivery.size / 1024 ** 2).toFixed(1)} MB
              </strong>
            )}
          </label>
          <p className="upload-note">
            ใช้ MP4 ที่เตรียมพร้อมเล่นแล้ว (ไม่เกิน 5 GiB) ระบบยังไม่แปลง codec
            หรือบีบอัดวิดีโออัตโนมัติ
          </p>
          {delivery && (
            <div className="local-upload-preview">
              <video ref={localVideoRef} controls playsInline preload="metadata" />
              <p>
                ตัวอย่างไฟล์บนเครื่อง ตรวจภาพและเสียงก่อนเปิดใช้ ไม่ใช่หลักฐาน private playback บน
                staging
              </p>
            </div>
          )}
          <details>
            <summary>ต้นฉบับก่อนลดขนาด (ถ้ามี)</summary>
            <label>
              ไฟล์ Master MP4
              <input
                type="file"
                accept="video/mp4"
                disabled={busy || !!receipt || ambiguous}
                onChange={(event) => {
                  const file = event.target.files?.item(0) ?? null;
                  try {
                    if (file) validateVideoFile(file);
                    setMaster(file);
                    setMessage('');
                  } catch (error) {
                    setMessage(error instanceof Error ? error.message : 'เลือกไฟล์ไม่ได้');
                  }
                }}
              />
            </label>
            <p>
              หากไม่ได้เลือกเพิ่ม จะเก็บไฟล์ที่เลือกไว้เป็นต้นฉบับและไฟล์เล่นแยกกัน
              ไม่ได้สร้างไฟล์ที่ optimize ใหม่
            </p>
          </details>
          {(busy || state === 'ready' || state === 'attached' || state === 'failed') && (
            <div>
              <progress aria-label="ความคืบหน้าการอัปโหลด" value={percent} max={100} />
              <span>{percent}%</span>
            </div>
          )}
          <p role={state === 'failed' ? 'alert' : 'status'}>{message}</p>
          {ambiguous && (
            <p role="alert">
              ยังยืนยันไม่ได้ว่าสร้างรายการแล้วหรือไม่ เพื่อไม่สร้างรายการซ้ำ กรุณาตรวจ Media
              Library ก่อนเริ่มใหม่
            </p>
          )}
          {unsaved && !busy && (
            <p role="note">
              <strong>บันทึกฉบับร่างก่อน</strong> แล้วปุ่มอัปโหลดและแนบวิดีโอจะกดได้
              ไฟล์ที่เลือกหรืออัปโหลดไว้ยังอยู่
            </p>
          )}
          <div className="upload-actions">
            {(state === 'idle' || state === 'failed') && (
              <button
                className="primary-button"
                disabled={!delivery || ambiguous || unsaved}
                onClick={() => void upload()}
              >
                {receipt ? 'ลองอัปโหลดรายการเดิมอีกครั้ง' : 'อัปโหลดวิดีโอ'}
              </button>
            )}
            {state === 'uploading' && (
              <button className="secondary-button" onClick={() => abortRef.current?.abort()}>
                ยกเลิกอัปโหลด
              </button>
            )}
            {state === 'ready' && (
              <label className="activation-confirmation">
                ยืนยันเปิดใช้วิดีโอนี้ พิมพ์ ACTIVATE MEDIA VERSION
                <input
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                  autoComplete="off"
                />
              </label>
            )}
            {state === 'ready' && (
              <button
                className="primary-button"
                disabled={unsaved || confirmation !== 'ACTIVATE MEDIA VERSION'}
                onClick={() => void attach()}
              >
                ตรวจแล้ว เปิดใช้และแนบวิดีโอ
              </button>
            )}
          </div>
          <small>ระหว่างอัปโหลดอย่าปิดหน้านี้ ยังไม่รองรับ resume ข้ามการรีสตาร์ตเบราว์เซอร์</small>
        </>
      )}
    </section>
  );
}
