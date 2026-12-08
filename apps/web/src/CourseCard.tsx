import type { LearningCourseSummary } from '@lms/contracts';
import { shop } from '@lms/shop';
import { useState } from 'react';

import { courseOpeningMessage, type CourseOpeningState } from './course-opening';
import { uploadedCoverUrl } from './course-art';

/** The original LMS course card: cover, access chip, title, summary, progress and one action. */
export function CourseCard({
  course,
  onOpen,
  courseOpening,
  coverImageUrl,
}: {
  course: LearningCourseSummary;
  onOpen: (course: LearningCourseSummary) => void;
  courseOpening?: CourseOpeningState | null;
  coverImageUrl?: string | undefined;
}) {
  const [failedCoverId, setFailedCoverId] = useState<string | null>(null);
  const locked = !course.access.allowed;
  const coverUrl = coverImageUrl ?? uploadedCoverUrl(course);
  const showCover = !!coverUrl && failedCoverId !== course.thumbnailMediaId;
  const opening = courseOpening?.slug === course.slug ? courseOpening : null;
  const errorId = `course-opening-${course.id}`;
  return (
    <article className={locked ? 'catalog-card is-locked' : 'catalog-card'}>
      <button
        className="catalog-cover-button"
        aria-label={`${locked ? 'ดูรายละเอียด' : 'เปิดห้องเรียน'} ${course.title}`}
        disabled={courseOpening?.loading && !locked}
        onClick={() => onOpen(course)}
      >
        <span className={`catalog-card-art${showCover ? ' has-cover' : ''}`} aria-hidden="true">
          {showCover ? (
            <img
              src={coverUrl ?? undefined}
              alt=""
              loading="lazy"
              onError={() => setFailedCoverId(course.thumbnailMediaId)}
            />
          ) : (
            <>
              <span>{shop.shortName}</span>
              <strong>{course.title}</strong>
              <small>LEARNING</small>
            </>
          )}
        </span>
      </button>
      <div className="catalog-card-body">
        <div className="card-status-row">
          <span className={`access-chip ${locked ? 'locked' : 'active'}`}>
            {locked
              ? 'ยังไม่ได้เปิดเรียน'
              : course.progress?.currentRevisionCompleted
                ? 'เรียนครบแล้ว'
                : 'พร้อมเข้าเรียน'}
          </span>
        </div>
        <h3>{course.title}</h3>
        <p>{course.subtitle ?? course.description}</p>
        {!locked && course.progress && (
          <div className="card-progress" aria-label={`${course.progress.percent}% complete`}>
            <div>
              <span>
                {course.progress.completedRequiredLessons}/{course.progress.requiredLessons}{' '}
                บทเรียนหลัก
              </span>
              <strong>{course.progress.percent}%</strong>
            </div>
            <div
              role="progressbar"
              aria-label="ความคืบหน้าคอร์ส"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={course.progress.percent}
            >
              <i style={{ width: `${course.progress.percent}%` }} />
            </div>
            {course.progress.historicalCompletion && <small>เคยเรียนครบแล้ว</small>}
            {course.progress.newRequiredLessons > 0 && (
              <small>มีบทเรียนใหม่ {course.progress.newRequiredLessons} บท</small>
            )}
          </div>
        )}
        <button
          aria-busy={opening?.loading || undefined}
          aria-describedby={opening?.error ? errorId : undefined}
          className={locked ? 'secondary-button' : 'primary-button'}
          disabled={courseOpening?.loading && !locked}
          onClick={() => onOpen(course)}
        >
          {locked
            ? 'ดูรายละเอียด'
            : opening?.loading
              ? 'กำลังเปิดคอร์ส…'
              : opening?.error
                ? 'ลองเปิดคอร์สอีกครั้ง'
                : 'ดูรายละเอียดคอร์ส'}
        </button>
        {opening?.loading && <p role="status">กำลังโหลดบทเรียนของคอร์สนี้…</p>}
        {opening?.error && (
          <div id={errorId} role="alert">
            <p>{courseOpeningMessage(opening.error)}</p>
            {opening.error.status === 401 && <a href="/login">เข้าสู่ระบบ</a>}
          </div>
        )}
      </div>
    </article>
  );
}
