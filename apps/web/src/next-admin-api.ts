import type { CourseTree } from '@lms/contracts';
import { clearNavigationCache, invalidateNavigationData } from './navigation-cache';
import { loadAdminClassroom } from './admin-classroom';
import { uploadImageMedia } from './image-upload';
import type { CoursePageContent } from './course-page-content';

export type NextAdminState = {
  courses: CourseTree[];
  covers: Record<string, string>;
  coursePages: Record<string, CoursePageContent>;
};
export type EditorReceipt = {
  course: CourseTree;
  revision: number;
  pageContent: CoursePageContent;
};
export interface NextAdminRuntime {
  initial: NextAdminState;
  save: (state: NextAdminState) => Promise<NextAdminState>;
  publish: (courseId: string) => Promise<NextAdminState>;
  uploadCover: (dataUrl: string) => Promise<string>;
  attachVideo: (courseId: string, lessonId: string, mediaId: string) => Promise<NextAdminState>;
}
export async function nextAdminRequest<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  if (method !== 'GET') invalidateNavigationData();
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
      : AbortSignal.timeout(30000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) clearNavigationCache();
    throw new Error(data?.error?.message ?? 'เชื่อมต่อระบบไม่สำเร็จ กรุณาลองใหม่');
  }
  return data as T;
}
export const editorPath = (id: string) =>
  `/api/admin/next/courses/${encodeURIComponent(id)}/editor`;

export async function loadNextAdminRuntime(signal?: AbortSignal): Promise<NextAdminRuntime> {
  const list = await loadAdminClassroom(signal);
  const receipts = new Map<string, EditorReceipt>();
  // Bound concurrency so large catalogs do not flood the backend.
  for (let i = 0; i < list.length; i += 4) {
    const batch = await Promise.all(
      list
        .slice(i, i + 4)
        .map((c) => nextAdminRequest<EditorReceipt>(editorPath(c.id), 'GET', undefined, signal)),
    );
    for (const receipt of batch) receipts.set(receipt.course.id, receipt);
  }
  const snapshot = (): NextAdminState =>
    structuredClone({
      courses: [...receipts.values()].map((r) => r.course),
      covers: Object.fromEntries(
        [...receipts.values()]
          .filter((r) => r.course.thumbnailMediaId)
          .map((r) => [
            r.course.id,
            `/api/admin/media/${encodeURIComponent(r.course.thumbnailMediaId!)}/image-preview`,
          ]),
      ),
      coursePages: Object.fromEntries(
        [...receipts.values()].map((r) => [r.course.id, r.pageContent]),
      ),
    });
  return {
    initial: snapshot(),
    async save(state) {
      for (const course of state.courses) {
        const prior = receipts.get(course.id);
        const pageContent = state.coursePages[course.id] ?? {
          benefits: [],
          audience: [],
          notFor: [],
          faq: [],
        };
        if (
          prior &&
          JSON.stringify(prior.course) === JSON.stringify(course) &&
          JSON.stringify(prior.pageContent) === JSON.stringify(pageContent)
        )
          continue;
        const saved = await nextAdminRequest<EditorReceipt>(editorPath(course.id), 'PUT', {
          revision: prior?.revision ?? null,
          course,
          pageContent,
        });
        receipts.set(course.id, saved);
      }
      for (const id of [...receipts.keys()].filter(
        (id) => !state.courses.some((c) => c.id === id),
      )) {
        await nextAdminRequest(
          `/api/admin/next/courses/${encodeURIComponent(id)}/archive`,
          'POST',
          {
            revision: receipts.get(id)!.revision,
            reason: 'ผู้ดูแลยืนยันนำคอร์สออกจากหน้าจัดการคอร์ส',
            typedConfirmation: 'ARCHIVE CONTENT',
          },
        );
        receipts.delete(id);
      }
      return snapshot();
    },
    async publish(id) {
      const receipt = receipts.get(id);
      if (!receipt) throw new Error('บันทึกคอร์สก่อนเผยแพร่');
      await nextAdminRequest(`/api/admin/next/courses/${encodeURIComponent(id)}/publish`, 'POST', {
        revision: receipt.revision,
        reason: 'ผู้ดูแลตรวจและยืนยันเผยแพร่คอร์สจากหน้าแก้ไข',
        typedConfirmation: 'PUBLISH COURSE',
      });
      receipts.set(id, await nextAdminRequest<EditorReceipt>(editorPath(id)));
      return snapshot();
    },
    uploadCover(dataUrl) {
      return uploadImageMedia(dataUrl, 'รูปปกคอร์ส', 'course-cover.webp');
    },
    async attachVideo(courseId, lessonId, mediaId) {
      await nextAdminRequest(
        `/api/admin/courses/${courseId}/lessons/${lessonId}/video-media`,
        'POST',
        { mediaId, reason: 'ผู้ดูแลตรวจและแนบคลิปจากหน้าบทเรียน' },
      );
      receipts.set(courseId, await nextAdminRequest<EditorReceipt>(editorPath(courseId)));
      return snapshot();
    },
  };
}
