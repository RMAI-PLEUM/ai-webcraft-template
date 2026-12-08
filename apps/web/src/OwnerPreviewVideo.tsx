import { useEffect, useMemo, useState } from 'react';
import { loadSelfAccount } from './account-security';
import { ProtectedVideo } from './ProtectedVideo';
import { bookmarkOwner, createOwnerVideoBookmark } from './owner-video-bookmark';

/** Admin media authorization stays on the existing preview endpoint. */
export function OwnerPreviewVideo(props: {
  active: boolean;
  courseSlug: string;
  lessonId: string;
  previewMediaId: string;
  title: string;
  poster?: string | null;
}) {
  const [ownerId, setOwnerId] = useState<string | null | undefined>(undefined);
  const [storageFailed, setStorageFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void loadSelfAccount(controller.signal)
      .then((account) => {
        if (!controller.signal.aborted) setOwnerId(bookmarkOwner(account));
      })
      .catch(() => {
        if (!controller.signal.aborted) setOwnerId(null);
      });
    return () => controller.abort();
  }, []);
  const bookmark = useMemo(
    () =>
      ownerId
        ? createOwnerVideoBookmark(() => window.localStorage, {
            ownerId,
            courseSlug: props.courseSlug,
            lessonId: props.lessonId,
          })
        : null,
    [ownerId, props.courseSlug, props.lessonId],
  );
  useEffect(() => {
    const flush = () => {
      bookmark?.flush();
    };
    const hidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      flush();
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [bookmark]);
  if (ownerId === undefined)
    return (
      <div className="video-placeholder" role="status">
        กำลังเตรียมวิดีโอ…
      </div>
    );
  return (
    <>
      <ProtectedVideo
        {...props}
        resumeForMediaVersion={bookmark?.read}
        onPlaybackEvent={(event) => {
          if (!bookmark || event.type === 'source-refreshed' || event.type === 'play') return;
          setStorageFailed(
            !bookmark.record(event.mediaVersionId, event.currentTime, event.type !== 'time'),
          );
        }}
      />
      <p className="lesson-summary" role="status">
        {!ownerId || storageFailed
          ? 'ยังจำตำแหน่งผู้ดูแลในเบราว์เซอร์นี้ไม่ได้ · ไม่กระทบความคืบหน้านักเรียน'
          : 'จำตำแหน่งผู้ดูแลเฉพาะบัญชีนี้ในเบราว์เซอร์นี้ · ไม่รวมในความคืบหน้านักเรียน'}
      </p>
    </>
  );
}
