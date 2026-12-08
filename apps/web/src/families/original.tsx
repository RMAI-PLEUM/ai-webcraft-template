import type { LearningCourseSummary } from '@lms/contracts';
import { useState } from 'react';

import { CourseCard } from '../CourseCard';
import { LearningShell } from '../LearningShell';
import { LmsNextCourseOverview } from '../LmsNextCourseOverview';
import {
  useCourseArt,
  type ClassroomProps,
  type CoursePageProps,
  type FamilyKit,
  type HomeProps,
} from './kit';

/*
 * F: ต้นฉบับ. The original LMS design this template was extracted from: a plain "คอร์สเรียน"
 * page with search, filters and rounded course cards, the course overview page, and the
 * classic classroom with the resizable lesson menu on the left. It reuses those original
 * screens as they are; only the shop's own name, art and courses appear in them.
 */

type Filter = 'all' | 'owned' | 'locked';

const FILTERS: Array<[Filter, string]> = [
  ['all', 'ทั้งหมด'],
  ['owned', 'คอร์สของฉัน'],
  ['locked', 'สำรวจคอร์ส'],
];

/** The original card, showing the course's designed art when the shop has it. */
function OriginalCard({
  course,
  onOpen,
}: {
  course: LearningCourseSummary;
  onOpen: (course: LearningCourseSummary) => void;
}) {
  const art = useCourseArt(course, 'landscape');
  return <CourseCard course={course} coverImageUrl={art?.url} onOpen={onOpen} />;
}

function CourseSection({
  id,
  title,
  courses,
  empty,
  onOpen,
}: {
  id: string;
  title: string;
  courses: LearningCourseSummary[];
  empty: string;
  onOpen: (course: LearningCourseSummary) => void;
}) {
  return (
    <section aria-labelledby={id}>
      <div className="section-heading">
        <div>
          <h2 id={id}>{title}</h2>
        </div>
        <span>{courses.length} คอร์ส</span>
      </div>
      {courses.length ? (
        <div className="course-card-grid">
          {courses.map((course) => (
            <OriginalCard key={course.id} course={course} onOpen={onOpen} />
          ))}
        </div>
      ) : (
        <p className="muted-panel">{empty}</p>
      )}
    </section>
  );
}

export function OriginalHome({ catalog, status, onOpen }: HomeProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const query = search.trim().toLocaleLowerCase();
  const matches = (course: LearningCourseSummary) =>
    `${course.title} ${course.subtitle ?? ''}`.toLocaleLowerCase().includes(query);
  const owned = catalog.active.filter(matches);
  const locked = catalog.locked.filter(matches);
  const open = (course: LearningCourseSummary) => {
    if (onOpen) onOpen(course);
    else window.location.assign(`/courses/${encodeURIComponent(course.slug)}`);
  };
  return (
    <div className="original-home">
      <section className="dashboard-hero">
        <div className="classroom-heading">
          <div>
            <h1>คอร์สเรียน</h1>
            <p>เรียนต่อจากที่ค้างไว้ หรือเลือกคอร์สที่พร้อมเรียน</p>
          </div>
          <label className="course-search">
            <span>ค้นหาคอร์ส</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="ชื่อคอร์สหรือหัวข้อ"
            />
          </label>
        </div>
        <div className="next-catalog-filters" role="group" aria-label="กรองคอร์สเรียน">
          {FILTERS.map(([value, label]) => (
            <button
              aria-pressed={filter === value}
              className="next-catalog-filter"
              key={value}
              onClick={() => setFilter(value)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
      </section>
      <div className="catalog-content" id="course-catalog">
        {status === 'loading' ? (
          <p className="muted-panel" role="status">
            กำลังโหลดคอร์ส…
          </p>
        ) : (
          <>
            {filter !== 'locked' && (
              <CourseSection
                id="active-courses-title"
                title="พร้อมเข้าเรียน"
                courses={owned}
                empty={
                  query
                    ? 'ไม่พบคอร์สที่ตรงกับคำค้น'
                    : 'ยังไม่มีคอร์สในบัญชีนี้ หากซื้อแล้ว โปรดตรวจสอบอีเมลที่ใช้ซื้อหรือติดต่อผู้ดูแล'
                }
                onOpen={open}
              />
            )}
            {filter !== 'owned' && (locked.length > 0 || filter === 'locked') && (
              <CourseSection
                id="discover-courses-title"
                title="คอร์สเพิ่มเติม"
                courses={locked}
                empty={query ? 'ไม่พบคอร์สที่ตรงกับคำค้น' : 'ยังไม่มีคอร์สอื่นให้สำรวจตอนนี้'}
                onOpen={open}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function OriginalCoursePage({ course, progress, onBack, onStart }: CoursePageProps) {
  const art = useCourseArt(course, 'landscape');
  return (
    <LmsNextCourseOverview
      course={course}
      progress={progress}
      coverImage={art?.url ?? null}
      onBack={onBack}
      onStart={onStart}
    />
  );
}

export function OriginalClassroom({
  course,
  initialLessonId,
  onBack,
  onOpenStudio,
  onLessonChange,
  previewMode,
}: ClassroomProps) {
  return (
    <LearningShell
      key={course.id}
      course={course}
      initialLessonId={initialLessonId}
      previewMode={previewMode ?? false}
      onBack={onBack}
      onOpenStudio={onOpenStudio}
      family="F"
      {...(onLessonChange ? { onLessonChange } : {})}
    />
  );
}

export const originalKit: FamilyKit = {
  Home: OriginalHome,
  CoursePage: OriginalCoursePage,
  Classroom: OriginalClassroom,
};
