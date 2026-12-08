import type { CourseTree } from '@lms/contracts';
import type { ReactNode } from 'react';

import { CheckIcon } from '../LearningShell';
import { LessonContent } from '../LessonContent';
import type { LessonSession } from '../lesson-session';
import { CourseImage } from './kit';

/**
 * Pieces of a lesson page that every custom classroom (streaming, instructor, gallery)
 * arranges in its own way. They all read from the same lesson session, so progress,
 * protected video and downloads behave exactly like the classic classroom.
 */

export function LessonNotices({
  session,
  previewMode,
  onOpenStudio,
}: {
  session: LessonSession;
  previewMode: boolean;
  onOpenStudio: (() => void) | null;
}) {
  const { loadError, retryLoad, displayProgress } = session;
  return (
    <>
      {previewMode && (
        <div className="preview-banner" role="note">
          <strong>ตัวอย่างสำหรับผู้ดูแล</strong>
          <span>แสดงบทเรียนที่บันทึกในระบบ ไม่บันทึกความคืบหน้าของผู้เรียน</span>
          {onOpenStudio && (
            <button className="secondary-button" type="button" onClick={onOpenStudio}>
              จัดการคอร์ส
            </button>
          )}
        </div>
      )}
      {loadError && (
        <div className="catalog-error" role="alert">
          <p>โหลดความคืบหน้าหรือเอกสารไม่สำเร็จ ข้อมูลอาจยังไม่ครบ</p>
          <button className="secondary-button" type="button" onClick={retryLoad}>
            ลองโหลดอีกครั้ง
          </button>
        </div>
      )}
      {displayProgress?.historicalCompletion && (
        <div className="historical-completion" role="status">
          <strong>เคยเรียนครบคอร์สแล้ว</strong>{' '}
          <span>
            {new Date(displayProgress.historicalCompletion.completedAt).toLocaleDateString('th-TH')}
          </span>
          {displayProgress.newRequiredLessons > 0 && (
            <small> · มีบทเรียนใหม่ {displayProgress.newRequiredLessons} บท</small>
          )}
        </div>
      )}
    </>
  );
}

export function CompleteButton({
  session,
  className = '',
}: {
  session: LessonSession;
  className?: string;
}) {
  const done = session.lessonProgress?.status === 'COMPLETED';
  return (
    <button
      className={`kit-complete${done ? ' is-complete' : ''} ${className}`.trim()}
      type="button"
      disabled={session.completeDisabled}
      onClick={() => void session.markLessonComplete(false)}
      aria-label={done ? 'เรียนจบแล้ว' : 'ทำเครื่องหมายว่าเรียนจบ'}
    >
      <CheckIcon />
      {session.completing ? 'กำลังบันทึก…' : done ? 'เรียนจบแล้ว' : 'เรียนจบ'}
    </button>
  );
}

/**
 * The video, or for a lesson without one, a still of the course art so the stage keeps
 * its shape. The still says the lesson is to be read below.
 */
export function LessonStage({
  session,
  course,
  className = '',
  stillNote = 'บทนี้เป็นบทอ่าน เนื้อหาอยู่ด้านล่าง',
  still,
}: {
  session: LessonSession;
  course: CourseTree;
  className?: string;
  /** Where to find the text of a lesson without video. */
  stillNote?: string;
  /** A family's own picture for the still, in place of the whole course art. */
  still?: ReactNode;
}) {
  if (session.video) return <div className={`kit-stage ${className}`.trim()}>{session.video}</div>;
  return (
    <div className={`kit-stage is-still ${className}`.trim()}>
      {still ?? <CourseImage course={course} shape="landscape" eager />}
      <p>
        <strong>{session.lesson?.title}</strong>
        <span>{stillNote}</span>
      </p>
    </div>
  );
}

/** Summary, lesson text, family extras and protected downloads. */
export function LessonText({
  session,
  course,
  previewMode,
  extras,
  showSummary = true,
}: {
  session: LessonSession;
  course: CourseTree;
  previewMode: boolean;
  extras?: ReactNode;
  showSummary?: boolean;
}) {
  const { lesson, activeLessonId, progressMessage, resources, downloadMessage } = session;
  if (!lesson) return null;
  return (
    <div className="kit-lesson-text" id="lesson-content" tabIndex={-1}>
      {showSummary && lesson.summary && <p className="lesson-summary">{lesson.summary}</p>}
      <p className="progress-sync-message" aria-live="polite">
        {progressMessage}
      </p>
      <LessonContent
        blocks={lesson.content}
        lessonTitle={lesson.title}
        courseSlug={course.slug}
        lessonId={activeLessonId}
        previewMode={previewMode}
      />
      {extras}
      {resources.length > 0 && (
        <section className="protected-resources" aria-labelledby="protected-resources-title">
          <h2 id="protected-resources-title">เอกสารประกอบคอร์ส</h2>
          <div>
            {resources.map((resource) => (
              <button
                key={resource.mediaId}
                type="button"
                onClick={() => void session.downloadResource(resource)}
              >
                <span>กดเพื่อโหลด {resource.displayName}</span>
              </button>
            ))}
          </div>
          <p aria-live="polite">{downloadMessage}</p>
        </section>
      )}
    </div>
  );
}

/** Shown when a course has no published lessons yet. */
export function EmptyClassroom({ onBack }: { onBack: () => void }) {
  return (
    <main className="kit-page kit-empty">
      <h1>คอร์สนี้ยังไม่มีบทเรียนที่เผยแพร่</h1>
      <p>กลับมาใหม่เมื่อทีมผู้สอนเผยแพร่บทเรียนแรก</p>
      <button className="secondary-button" type="button" onClick={onBack}>
        กลับไปที่คอร์ส
      </button>
    </main>
  );
}

/** Previous / next lesson buttons. */
export function LessonPager({ session }: { session: LessonSession }) {
  const { previous, next, selectLesson } = session;
  return (
    <nav className="kit-pager" aria-label="เปลี่ยนบทเรียน">
      <button
        type="button"
        disabled={!previous}
        onClick={() => previous && selectLesson(previous.id)}
      >
        <small>บทก่อนหน้า</small>
        <span>{previous?.title ?? 'บทแรก'}</span>
      </button>
      <button type="button" disabled={!next} onClick={() => next && selectLesson(next.id)}>
        <small>บทถัดไป</small>
        <span>{next?.title ?? 'จบคอร์ส'}</span>
      </button>
    </nav>
  );
}
