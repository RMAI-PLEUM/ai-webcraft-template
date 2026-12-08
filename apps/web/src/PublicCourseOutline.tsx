import type { LessonContentBlock } from '@lms/contracts';
import { useEffect, useState, type ReactNode } from 'react';

import { lessonPosterUrl } from './course-art';
import { LessonContent } from './LessonContent';
import { ProtectedVideo } from './ProtectedVideo';
import { useModalFocus } from './use-modal-focus';

export type PublicOutline = {
  moduleCount: number;
  lessonCount: number;
  totalDurationSeconds: number;
  modules: Array<{
    id: string;
    title: string;
    lessons: Array<{
      id: string;
      title: string;
      durationSeconds: number;
      hasVideo: boolean;
      freePreview: boolean;
    }>;
  }>;
};

export type OutlineLesson = PublicOutline['modules'][number]['lessons'][number];

export function formatTotalDuration(seconds: number): string | null {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return null;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} นาที`;
  return rest ? `${hours} ชม. ${rest} นาที` : `${hours} ชม.`;
}

export function outlineStats(outline: PublicOutline): string[] {
  const duration = formatTotalDuration(outline.totalDurationSeconds);
  return [
    `${outline.moduleCount} หมวด`,
    `${outline.lessonCount} บทเรียน`,
    ...(duration ? [`เวลารวม ${duration}`] : []),
  ];
}

export type OutlineDialogState =
  | { kind: 'sign-in'; lesson: OutlineLesson }
  | { kind: 'locked'; lesson: OutlineLesson }
  | { kind: 'preview'; lesson: OutlineLesson };

function PreviewBody({ slug, lesson }: { slug: string; lesson: OutlineLesson }) {
  const [content, setContent] = useState<LessonContentBlock[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(
      `/api/learning/courses/${encodeURIComponent(slug)}/preview/${encodeURIComponent(lesson.id)}`,
      { credentials: 'same-origin', cache: 'no-store', signal: controller.signal },
    )
      .then(async (response) => {
        if (!response.ok) throw new Error('PREVIEW_UNAVAILABLE');
        return (await response.json()) as { lesson: { content: LessonContentBlock[] } };
      })
      .then((result) => {
        if (!controller.signal.aborted) setContent(result.lesson.content);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [slug, lesson.id]);
  if (failed) return <p role="alert">เปิดบทเรียนนี้ไม่ได้ กรุณาลองใหม่อีกครั้ง</p>;
  return (
    <>
      {lesson.hasVideo && (
        <ProtectedVideo
          courseSlug={slug}
          lessonId={lesson.id}
          title={lesson.title}
          freePreview
          poster={lessonPosterUrl(
            { slug, thumbnailMediaId: null },
            content ? { id: lesson.id, content } : null,
            { freePreview: true },
          )}
        />
      )}
      {content === null ? (
        <p role="status">กำลังโหลดบทเรียน…</p>
      ) : (
        content.length > 0 && (
          <LessonContent
            blocks={content}
            courseSlug={slug}
            lessonId={lesson.id}
            lessonTitle={lesson.title}
            previewMode={false}
            freePreview
          />
        )
      )}
    </>
  );
}

export function OutlineDialog({
  dialog,
  slug,
  loginHref,
  buyAction,
  onClose,
}: {
  dialog: OutlineDialogState;
  slug: string;
  loginHref: string;
  buyAction: ReactNode;
  onClose: () => void;
}) {
  const ref = useModalFocus(true, onClose);
  const title =
    dialog.kind === 'sign-in'
      ? 'เข้าสู่ระบบเพื่อดูบทเรียนฟรี'
      : dialog.kind === 'locked'
        ? 'บทเรียนนี้สำหรับผู้ที่ซื้อคอร์ส'
        : dialog.lesson.title;
  return (
    <div className="next-outline-backdrop" onClick={onClose}>
      <section
        ref={ref}
        className={`next-outline-dialog${dialog.kind === 'preview' ? ' is-preview' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="next-outline-dialog-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h2 id="next-outline-dialog-title">{title}</h2>
          <button type="button" aria-label="ปิด" onClick={onClose}>
            ×
          </button>
        </header>
        {dialog.kind === 'sign-in' && (
          <>
            <p>บท “{dialog.lesson.title}” เปิดให้ดูฟรี เพียงเข้าสู่ระบบหรือสมัครสมาชิกฟรี</p>
            <a className="next-store-buy" href={loginHref}>
              เข้าสู่ระบบ / สมัครฟรี
            </a>
          </>
        )}
        {dialog.kind === 'locked' && (
          <>
            <p>ซื้อคอร์สนี้เพื่อเรียนบท “{dialog.lesson.title}” และบทเรียนทั้งหมด</p>
            {buyAction}
          </>
        )}
        {dialog.kind === 'preview' && <PreviewBody slug={slug} lesson={dialog.lesson} />}
      </section>
    </div>
  );
}
