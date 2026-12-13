import type { LearningCourseCatalogResponse, LearningCourseSummary } from '@lms/contracts';
import type { ThemeDefinition } from '@lms/shop';
import { useState } from 'react';

import { courseOpeningMessage, type CourseOpeningState } from './course-opening';

export { CourseCard } from './CourseCard';
import { familyKit } from './families';
import { CoverOverrides } from './families/kit';
import { LmsNextAdmin } from './LmsNextAdmin';
import { currentTheme, familyOf } from './shop-layout';
import { SampleLabel, SiteFrame } from './SiteFrame';
import { useCourseTrees, useLearnerCatalog, type CourseTrees } from './use-catalog';

interface StudentDashboardProps {
  courseOpening?: CourseOpeningState | null;
  onOpenCourse: (slug: string, lessonId?: string | null) => void;
  onOpenOverview?: ((slug: string) => void) | undefined;
  onOpenStudio: (() => void) | null;
  previewCatalog?: LearningCourseCatalogResponse;
  previewTrees?: CourseTrees;
  /** Admin preview: cover URLs by course id (the learner cover route needs a student). */
  previewCoverImages?: Record<string, string>;
  previewNote?: string;
  /** The template to render; defaults to shop.config.json (or the dev preview). */
  theme?: ThemeDefinition;
}

/** Feedback while a course opens from the home page, with a retry on failure. */
function CourseOpeningNotice({
  opening,
  onRetry,
}: {
  opening: CourseOpeningState;
  onRetry: () => void;
}) {
  if (opening.loading)
    return (
      <p className="kit-notice" role="status" aria-busy="true">
        กำลังโหลดบทเรียนของคอร์สนี้…
      </p>
    );
  if (!opening.error) return null;
  return (
    <div className="kit-notice is-error" role="alert" id="course-opening-error">
      <p>{courseOpeningMessage(opening.error)}</p>
      {opening.error.status === 401 ? (
        <a href="/login">เข้าสู่ระบบ</a>
      ) : (
        <button type="button" className="secondary-button" onClick={onRetry}>
          ลองเปิดคอร์สอีกครั้ง
        </button>
      )}
    </div>
  );
}

/** The learner home: the template family's own home page inside the site frame. */
export function StudentDashboard({
  courseOpening,
  onOpenCourse,
  onOpenOverview,
  onOpenStudio,
  previewCatalog,
  previewTrees,
  previewCoverImages,
  previewNote,
  theme = currentTheme(),
}: StudentDashboardProps) {
  const adminRuntime = Boolean(onOpenStudio && !previewCatalog);
  const { catalog, status, errorCode, reload } = useLearnerCatalog(previewCatalog, !adminRuntime);
  const trees = useCourseTrees(
    adminRuntime ? [] : catalog.active,
    previewTrees ?? (previewCatalog ? {} : undefined),
  );
  const [covers] = useState(() => previewCoverImages ?? {});

  // Teachers keep the course studio at the normal entry; it checks roles on the server.
  if (adminRuntime) return <LmsNextAdmin />;

  const kit = familyKit(familyOf(theme));
  const open = (course: LearningCourseSummary) => {
    if (onOpenOverview) onOpenOverview(course.slug);
    else if (course.access.allowed) onOpenCourse(course.slug, course.progress?.continueLessonId);
    else window.location.assign(`/courses/${encodeURIComponent(course.slug)}`);
  };
  const continueCourse = (course: LearningCourseSummary) => {
    if (course.access.allowed) onOpenCourse(course.slug, course.progress?.continueLessonId);
    else open(course);
  };

  return (
    <SiteFrame
      className={`template-home family-${theme.family.id}`}
      header={{ suppressDashboard: Boolean(previewCatalog), nav: theme.structure.nav }}
    >
      {previewCatalog && (
        <p className="kit-preview-note">
          <SampleLabel>{previewNote ?? 'ข้อมูลตัวอย่าง · ไม่ใช่ข้อมูลผู้เรียนจริง'}</SampleLabel>
        </p>
      )}
      {courseOpening && (
        <CourseOpeningNotice
          opening={courseOpening}
          onRetry={() => onOpenCourse(courseOpening.slug)}
        />
      )}
      {status === 'error' ? (
        <section className="kit-page kit-empty" role="alert">
          <h1>{errorCode === 401 ? 'เข้าสู่ระบบเพื่อเข้าเรียน' : 'โหลดคอร์สไม่สำเร็จ'}</h1>
          <p>
            {errorCode === 401
              ? 'เข้าสู่ระบบด้วยอีเมลที่ใช้ซื้อคอร์ส เพื่อเปิดห้องเรียนของคุณ'
              : 'ตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง'}
          </p>
          {errorCode === 401 ? (
            <a className="primary-button" href="/login">
              เข้าสู่ระบบ
            </a>
          ) : (
            <button type="button" className="primary-button" onClick={reload}>
              ลองอีกครั้ง
            </button>
          )}
        </section>
      ) : (
        <CoverOverrides value={covers}>
          <kit.Home
            catalog={catalog}
            trees={trees}
            status={status}
            structure={theme.structure}
            onOpen={open}
            onContinue={continueCourse}
            onOpenLesson={(course, lessonId) =>
              course.access.allowed ? onOpenCourse(course.slug, lessonId) : open(course)
            }
          />
        </CoverOverrides>
      )}
    </SiteFrame>
  );
}
