import { useState } from 'react';
import { LmsNextCourseOverview } from './LmsNextCourseOverview';
import { LearningShell } from './LearningShell';
import { emptyCoursePageContent } from './course-page-content';
import type { NextAdminState } from './next-admin-api';

/** Receives only the authenticated admin editor snapshot; never grants learner access. */
export function LmsNextAdminCourseView({
  state,
  courseId,
  backHref,
}: {
  state: NextAdminState;
  courseId: string;
  backHref?: string | undefined;
}) {
  const [lessonId, setLessonId] = useState<string | null>(null);
  const course = state.courses.find((item) => item.id === courseId);
  if (!course)
    return (
      <main className="next-admin-container">
        <h1>ไม่พบคอร์สที่บันทึก</h1>
        <p>กลับไปตรวจสอบและบันทึกฉบับร่างก่อนเปิดตัวอย่าง</p>
        <a href="/admin/next">กลับหน้าจัดการคอร์ส</a>
      </main>
    );
  const editHref = `/admin/next?view=course&course=${encodeURIComponent(course.id)}`;
  const returnHref = backHref ?? editHref;
  return (
    <>
      <aside className="next-admin-ribbon" role="note">
        <strong>ตัวอย่างฉบับที่บันทึก · สำหรับผู้ดูแล</strong>
        <span>ไม่เผยแพร่และไม่บันทึกความคืบหน้าการเรียน</span>
        <a href={returnHref}>{backHref ? 'กลับไปดูมุมนักเรียน' : 'กลับไปแก้ไขคอร์ส'}</a>
      </aside>
      {lessonId ? (
        <LearningShell
          key={course.id}
          course={course}
          initialLessonId={lessonId}
          previewMode
          onBack={() => setLessonId(null)}
          onOpenStudio={() => window.location.assign(editHref)}
        />
      ) : (
        <LmsNextCourseOverview
          previewMode
          course={course}
          progress={null}
          pageContent={state.coursePages[course.id] ?? emptyCoursePageContent()}
          coverImage={state.covers[course.id] ?? null}
          onBack={() => window.location.assign(returnHref)}
          onStart={(id) => setLessonId(id)}
        />
      )}
    </>
  );
}
