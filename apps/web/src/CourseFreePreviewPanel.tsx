import type { CourseTree } from '@lms/contracts';
import { useEffect, useState } from 'react';

import { nextAdminRequest } from './next-admin-api';

const basePath = (courseId: string) => `/api/admin/next/courses/${encodeURIComponent(courseId)}`;

/** Per-lesson free preview. Saved immediately; any signed-in account can then watch that lesson. */
export function CourseFreePreviewPanel({ course }: { course: CourseTree }) {
  const [freeIds, setFreeIds] = useState<Set<string> | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  // The parent keys this panel by course, so switching courses remounts with fresh state.
  useEffect(() => {
    const controller = new AbortController();
    void nextAdminRequest<{ lessonIds: string[] }>(
      `${basePath(course.id)}/free-previews`,
      'GET',
      undefined,
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) setFreeIds(new Set(result.lessonIds));
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setMessage(error instanceof Error ? error.message : 'โหลดข้อมูลไม่สำเร็จ');
      });
    return () => controller.abort();
  }, [course.id]);

  async function toggle(lessonId: string, freePreview: boolean) {
    setBusyId(lessonId);
    setMessage('');
    try {
      const result = await nextAdminRequest<{ lessonIds: string[] }>(
        `${basePath(course.id)}/lessons/${encodeURIComponent(lessonId)}/free-preview`,
        'PUT',
        { freePreview },
      );
      setFreeIds(new Set(result.lessonIds));
      setMessage(freePreview ? 'เปิดให้ดูฟรีแล้ว' : 'ปิดการดูฟรีแล้ว');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setBusyId(null);
    }
  }

  const lessons = course.modules.flatMap((module) =>
    module.lessons.map((lesson) => ({ ...lesson, moduleTitle: module.title })),
  );

  return (
    <section className="next-admin-paper next-admin-storefront" aria-label="บทเรียนดูฟรี">
      <h2>บทเรียนดูฟรี</h2>
      <p className="next-admin-cover-help">
        บทที่เปิดไว้ ผู้ที่ล็อกอินแล้ว (รวมสมาชิกฟรี) ดูได้โดยไม่ต้องซื้อคอร์ส
        บทอื่นยังล็อกเหมือนเดิม มีผลทันทีกับบทที่เผยแพร่แล้ว
      </p>
      {freeIds === null ? (
        <p role={message ? 'alert' : 'status'}>{message || 'กำลังโหลด…'}</p>
      ) : lessons.length === 0 ? (
        <p>ยังไม่มีบทเรียนในคอร์สนี้</p>
      ) : (
        lessons.map((lesson) => (
          <label className="next-admin-check" key={lesson.id}>
            <input
              type="checkbox"
              checked={freeIds.has(lesson.id)}
              disabled={busyId !== null}
              onChange={(event) => void toggle(lesson.id, event.target.checked)}
            />
            <span>
              {lesson.title || 'บทเรียนไม่มีชื่อ'}
              <small> · {lesson.moduleTitle}</small>
            </span>
          </label>
        ))
      )}
      {freeIds !== null && message && <p role="status">{message}</p>}
    </section>
  );
}
