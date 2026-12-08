import type { LearningCourseCatalogResponse } from '@lms/contracts';

import { StudentDashboard } from './StudentDashboard';
import type { NextAdminState } from './next-admin-api';

/** Visual-only learner catalog assembled from an authorized admin snapshot. */
export function studentCatalogFromAdminState(state: NextAdminState): LearningCourseCatalogResponse {
  return {
    active: state.courses
      .filter((course) => course.status === 'PUBLISHED' && course.publishedAt !== null)
      .map((course) => ({
        access: {
          allowed: true,
          evaluatedAt: course.publishedAt!,
          nextChangeAt: null,
          reason: 'ALLOWED' as const,
        },
        description: course.description,
        id: course.id,
        publishedAt: course.publishedAt!,
        slug: course.slug,
        subtitle: course.subtitle,
        thumbnailMediaId: course.thumbnailMediaId,
        title: course.title,
      })),
    locked: [],
  };
}

export function adminStudentCoursePreviewHref(courseId: string): string {
  return `/admin/next?view=course-preview&course=${encodeURIComponent(courseId)}&from=student`;
}

export function LmsNextAdminStudentView({ state }: { state: NextAdminState }) {
  const catalog = studentCatalogFromAdminState(state);
  const openCourse = (slug: string) => {
    const course = state.courses.find((item) => item.slug === slug && item.status === 'PUBLISHED');
    if (!course) return;
    window.location.assign(adminStudentCoursePreviewHref(course.id));
  };

  return (
    <>
      <aside className="next-admin-ribbon" role="note">
        <strong>ตัวอย่างมุมนักเรียน · สำหรับผู้ดูแล</strong>
        <span>แสดงจากฉบับที่บันทึก ไม่ใช่บัญชีนักเรียนจริง และไม่บันทึกความคืบหน้า</span>
        <a href="/admin/next">กลับหน้าจัดการ</a>
      </aside>
      <StudentDashboard
        previewCatalog={catalog}
        previewCoverImages={state.covers}
        previewNote="พรีวิวสำหรับผู้ดูแล · ไม่เปลี่ยนสิทธิ์หรือความคืบหน้านักเรียน"
        onOpenCourse={openCourse}
        onOpenOverview={openCourse}
        onOpenStudio={null}
      />
    </>
  );
}
