import type { CourseTree, MediaLibraryItem } from '@lms/contracts';
import { useEffect, useRef, useState } from 'react';
import { beforeNavigateEvent } from './client-navigation';

import { LearnerHeader } from './LearnerHeader';
import { CourseFreePreviewPanel } from './CourseFreePreviewPanel';
import { CourseStorefrontPanel } from './CourseStorefrontPanel';
import { LmsNextCoursePageEditor } from './LmsNextCoursePageEditor';
import { LmsNextDashboard } from './LmsNextDashboard';
import { InlineLessonVideo } from './InlineLessonVideo';
import { RecentAuthPanel } from './RecentAuthPanel';
import { LessonContentEditor } from './LessonContentEditor';
import { nextAdminRequest } from './next-admin-api';
import type { NextAdminRuntime, NextAdminState } from './next-admin-api';
import { emptyCoursePageContent, type CoursePageContent } from './course-page-content';
import { adminHref, readAdminLocation, type AdminView } from './admin-routes';
import { prepareImage as prepareCover } from './image-upload';
import { useModalFocus } from './use-modal-focus';
import { shop } from '@lms/shop';

type View = AdminView;
type ConfirmAction = {
  label: string;
  run: () => void;
  title?: string;
  confirmLabel?: string;
  explanation?: string;
};
function newCourse(): CourseTree {
  return {
    id: crypto.randomUUID(),
    slug: 'new-course',
    title: '',
    subtitle: '',
    description: '',
    status: 'DRAFT',
    visibility: 'UNLISTED',
    publishedAt: null,
    thumbnailMediaId: null,
    modules: [],
  };
}

export function LmsNextAdminEditor({ runtime }: { runtime: NextAdminRuntime }) {
  const [initial] = useState(() => runtime.initial);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [videoBusy, setVideoBusy] = useState(false);
  const [initialRoute] = useState(() =>
    readAdminLocation(new URL(window.location.href), initial.courses),
  );
  const [courses, setCourses] = useState<CourseTree[]>(initial.courses);
  const [covers, setCovers] = useState<Record<string, string>>(initial.covers);
  const [coursePages, setCoursePages] = useState(initial.coursePages);
  const [draftCourse, setDraftCourse] = useState<CourseTree | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState(() => JSON.stringify(initial));
  const [view, setView] = useState<View>(initialRoute.view);
  const [courseId, setCourseId] = useState(initialRoute.courseId);
  const [moduleId, setModuleId] = useState(initialRoute.moduleId);
  const [lessonId, setLessonId] = useState(initialRoute.lessonId);
  const [message, setMessage] = useState('');
  const [coverError, setCoverError] = useState('');
  const [coverBusy, setCoverBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const confirmRef = useModalFocus(confirmAction !== null, () => setConfirmAction(null));
  const course =
    draftCourse?.id === courseId
      ? draftCourse
      : (courses.find((item) => item.id === courseId) ?? null);
  const pageContent = course
    ? (coursePages[course.id] ?? emptyCoursePageContent())
    : emptyCoursePageContent();
  const module = course?.modules.find((item) => item.id === moduleId) ?? null;
  const lesson = module?.lessons.find((item) => item.id === lessonId) ?? null;
  const dirty =
    draftCourse !== null || JSON.stringify({ courses, covers, coursePages }) !== savedSnapshot;
  const createOnMount = useRef(false);
  const [images, setImages] = useState<MediaLibraryItem[]>([]);
  const [mediaReload, setMediaReload] = useState(0);
  const [mediaError, setMediaError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void nextAdminRequest<{ media: MediaLibraryItem[] }>(
      '/api/admin/media?status=ACTIVE',
      'GET',
      undefined,
      controller.signal,
    )
      .then((data) => {
        if (!controller.signal.aborted) {
          setImages(data.media);
          setMediaError('');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setMediaError('โหลดคลังรูปภาพไม่สำเร็จ');
      });
    return () => controller.abort();
  }, [runtime, mediaReload]);
  useEffect(() => {
    if (
      !createOnMount.current &&
      new URLSearchParams(window.location.search).get('create') === '1'
    ) {
      createOnMount.current = true;
      const item = newCourse();
      item.id = crypto.randomUUID();
      item.slug = `course-${item.id}`;
      setDraftCourse(item);
      setCourseId(item.id);
      setView('course');
      setCoursePages((current) => ({ ...current, [item.id]: emptyCoursePageContent() }));
      window.history.replaceState(null, '', `/admin/next?view=course&course=${item.id}`);
    }
  }, [runtime]);

  function editorHref(...args: Parameters<typeof adminHref>) {
    return adminHref(...args);
  }
  function applySaved(saved: NextAdminState) {
    setCourses(saved.courses);
    setCovers(saved.covers);
    setCoursePages(saved.coursePages);
    setDraftCourse(null);
    setSavedSnapshot(JSON.stringify(saved));
  }
  useEffect(() => {
    if (!dirty && !saving && !videoBusy && !coverBusy) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    // Keep native beforeunload protection when an in-app tab link avoids reload.
    // Stay on the editor until the draft/upload is saved or explicitly discarded.
    const stay = (event: Event) => {
      event.preventDefault();
      setMessage('กรุณาบันทึกหรือยกเลิกการแก้ไข และรออัปโหลดให้เสร็จก่อนเปลี่ยนหน้า');
    };
    window.addEventListener(beforeNavigateEvent, stay);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener(beforeNavigateEvent, stay);
    };
  }, [dirty, saving, videoBusy, coverBusy]);

  useEffect(() => {
    const restore = () => {
      const route = readAdminLocation(new URL(window.location.href), courses);
      setView(route.view);
      setCourseId(route.courseId);
      setModuleId(route.moduleId);
      setLessonId(route.lessonId);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [courses]);

  function pushLocation(href: string) {
    if (`${window.location.pathname}${window.location.search}` !== href) {
      window.history.pushState(null, '', href);
    }
  }

  function mutate(update: (current: CourseTree[]) => CourseTree[]) {
    setCourses(update);
    setMessage('ยังไม่ได้บันทึกการเปลี่ยนแปลง');
  }

  function updateCourse(update: (current: CourseTree) => CourseTree) {
    if (draftCourse?.id === courseId) {
      setDraftCourse((current) => (current ? update(current) : current));
      setMessage('คอร์สใหม่นี้ยังไม่อยู่บนหน้ารวมคอร์ส กดบันทึกเมื่อกรอกข้อมูลครบ');
      return;
    }
    mutate((current) => current.map((item) => (item.id === courseId ? update(item) : item)));
  }

  function updatePageContent(update: (current: CoursePageContent) => CoursePageContent) {
    if (!course) return;
    setCoursePages((current) => ({
      ...current,
      [course.id]: update(current[course.id] ?? emptyCoursePageContent()),
    }));
    setMessage('ยังไม่ได้บันทึกเนื้อหาหน้าคอร์ส');
  }

  function updateModule(
    update: (current: CourseTree['modules'][number]) => CourseTree['modules'][number],
  ) {
    updateCourse((current) => ({
      ...current,
      modules: current.modules.map((item) => (item.id === moduleId ? update(item) : item)),
    }));
  }

  function updateLesson(
    update: (current: NonNullable<typeof lesson>) => NonNullable<typeof lesson>,
  ) {
    updateModule((current) => ({
      ...current,
      lessons: current.lessons.map((item) => (item.id === lessonId ? update(item) : item)),
    }));
  }

  async function save() {
    if (savingRef.current || videoBusy) return;
    if (coverBusy) {
      setMessage('กำลังเตรียมรูปปก กรุณารอสักครู่แล้วกดบันทึกอีกครั้ง');
      return;
    }
    const nextCourses = draftCourse ? [...courses, draftCourse] : courses;
    const valid = nextCourses.every(
      (item) =>
        item.title.trim() &&
        item.modules.every(
          (section) => section.title.trim() && section.lessons.every((entry) => entry.title.trim()),
        ),
    );
    if (!valid || (draftCourse && !draftCourse.subtitle?.trim())) {
      setMessage('กรุณาใส่ชื่อคอร์ส คำอธิบายสั้น ชื่อหมวดและชื่อบทเรียนที่เพิ่มให้ครบก่อนบันทึก');
      return;
    }
    const pageContentValid = Object.values(coursePages).every(
      (content) =>
        content.benefits.every((item) => item.title.trim() && item.description.trim()) &&
        content.audience.every((item) => item.trim()) &&
        content.notFor.every((item) => item.trim()) &&
        content.faq.every((item) => item.question.trim() && item.answer.trim()),
    );
    if (!pageContentValid) {
      setMessage('กรุณากรอกหัวข้อ รายละเอียด รายการ และคำตอบที่เพิ่มให้ครบก่อนบันทึก');
      return;
    }
    try {
      savingRef.current = true;
      setSaving(true);
      const removedCourse = (JSON.parse(savedSnapshot) as NextAdminState).courses.some(
        (item) => !nextCourses.some((next) => next.id === item.id),
      );
      const saved = await runtime.save({ courses: nextCourses, covers, coursePages });
      applySaved(saved);
      setMessage(
        removedCourse
          ? 'บันทึกแล้ว คอร์สที่นำออกจะเข้าเรียนไม่ได้ แต่ประวัติยังเก็บไว้ เนื้อหาอื่นเป็นฉบับร่างจนกดเผยแพร่'
          : 'บันทึกฉบับร่างแล้ว กดเผยแพร่เมื่อพร้อมให้นักเรียนเห็น',
      );
    } catch (cause) {
      setMessage(
        cause instanceof Error ? cause.message : 'บันทึกไม่สำเร็จ ข้อมูลที่แก้ยังอยู่ในหน้านี้',
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function publish() {
    if (!course || dirty || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      applySaved(await runtime.publish(course.id));
      setMessage('เผยแพร่คอร์สแล้ว นักเรียนจะเห็นเนื้อหาที่บันทึกนี้');
    } catch (cause) {
      setMessage(
        cause instanceof Error ? cause.message : 'ยังยืนยันผลเผยแพร่ไม่ได้ กรุณาโหลดคอร์สใหม่',
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function addCourse() {
    if (savingRef.current || videoBusy || coverBusy) return;
    if (draftCourse) {
      setMessage('กรุณาบันทึกหรือยกเลิกคอร์สใหม่ที่กำลังแก้ก่อน');
      return;
    }
    const item = newCourse();
    item.slug = `course-${item.id}`;
    setDraftCourse(item);
    setCoursePages((current) => ({ ...current, [item.id]: emptyCoursePageContent() }));
    setCourseId(item.id);
    setModuleId('');
    setLessonId('');
    setCoverError('');
    setMessage('กรอกชื่อคอร์สและคำอธิบายสั้น แล้วกดบันทึก การ์ดจึงจะปรากฏ');
    setView('course');
    pushLocation(editorHref('course', { courseId: item.id }));
  }

  function leaveDraft(nextView: 'catalog' | 'dashboard') {
    if (savingRef.current || videoBusy || coverBusy) {
      setMessage('กรุณารอการบันทึกหรืออัปโหลดให้เสร็จก่อน');
      return;
    }
    if (!draftCourse) {
      setView(nextView);
      pushLocation(editorHref(nextView));
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const discard = () => {
      setDraftCourse(null);
      setCovers((current) => {
        const next = { ...current };
        delete next[draftCourse.id];
        return next;
      });
      setCoursePages((current) => {
        const next = { ...current };
        delete next[draftCourse.id];
        return next;
      });
      setCourseId(courses[0]?.id ?? '');
      setCoverError('');
      setMessage('ยกเลิกคอร์สใหม่ที่ยังไม่บันทึกแล้ว ไม่มีการ์ดถูกสร้าง');
      setView(nextView);
      pushLocation(editorHref(nextView));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    if (
      draftCourse.title.trim() ||
      draftCourse.subtitle?.trim() ||
      draftCourse.description.trim() ||
      draftCourse.modules.length ||
      covers[draftCourse.id]
    ) {
      setConfirmAction({
        label: 'ข้อมูลที่กรอกและรูปปกของคอร์สใหม่นี้จะไม่ถูกบันทึก',
        title: 'ยกเลิกคอร์สใหม่?',
        confirmLabel: 'ทิ้งฉบับร่าง',
        explanation: 'คอร์สนี้ยังไม่ปรากฏบนหน้ารวมคอร์ส',
        run: discard,
      });
    } else {
      discard();
    }
  }

  function backToCatalog() {
    leaveDraft('catalog');
  }

  function openDashboard() {
    if (view === 'dashboard') return;
    leaveDraft('dashboard');
  }

  async function chooseCover(file: File | undefined) {
    if (!file || !course) return;
    setCoverBusy(true);
    setCoverError('');
    try {
      const image = await prepareCover(file);
      const mediaId = await runtime.uploadCover(image);
      updateCourse((current) => ({ ...current, thumbnailMediaId: mediaId }));
      setCovers((current) => ({
        ...current,
        [course.id]: `/api/admin/media/${encodeURIComponent(mediaId)}/image-preview`,
      }));
      setMessage('อัปโหลดรูปปกแล้ว กดบันทึกเพื่อแนบกับคอร์ส');
    } catch (cause) {
      setCoverError(cause instanceof Error ? cause.message : 'เปิดรูปภาพไม่สำเร็จ');
    } finally {
      setCoverBusy(false);
      if (coverInput.current) coverInput.current.value = '';
    }
  }

  function addModule() {
    if (!course) return;
    const id = crypto.randomUUID();
    updateCourse((current) => ({
      ...current,
      modules: [
        ...current.modules,
        {
          id,
          title: 'หมวดใหม่',
          description: '',
          lessons: [],
          sortOrder: current.modules.length,
          status: 'DRAFT',
        },
      ],
    }));
    setModuleId(id);
  }

  function reorderModule(index: number, offset: number) {
    updateCourse((current) => {
      const modules = [...current.modules];
      const target = index + offset;
      if (target < 0 || target >= modules.length) return current;
      [modules[index], modules[target]] = [modules[target]!, modules[index]!];
      return { ...current, modules: modules.map((item, sortOrder) => ({ ...item, sortOrder })) };
    });
  }
  function reorderLesson(sectionId: string, index: number, offset: number) {
    updateCourse((current) => ({
      ...current,
      modules: current.modules.map((section) => {
        if (section.id !== sectionId) return section;
        const lessons = [...section.lessons];
        const target = index + offset;
        if (target < 0 || target >= lessons.length) return section;
        [lessons[index], lessons[target]] = [lessons[target]!, lessons[index]!];
        return { ...section, lessons: lessons.map((item, sortOrder) => ({ ...item, sortOrder })) };
      }),
    }));
  }

  function addLesson(targetModuleId: string) {
    if (!course) return;
    const id = crypto.randomUUID();
    updateCourse((current) => ({
      ...current,
      modules: current.modules.map((section) =>
        section.id === targetModuleId
          ? {
              ...section,
              lessons: [
                ...section.lessons,
                {
                  id,
                  moduleId: targetModuleId,
                  title: 'บทเรียนใหม่',
                  slug: `lesson-${id}`,
                  summary: '',
                  content: [],
                  videoMediaId: null,
                  requiredForCompletion: true,
                  sortOrder: section.lessons.length,
                  status: 'DRAFT',
                },
              ],
            }
          : section,
      ),
    }));
    setModuleId(targetModuleId);
    setLessonId(id);
    setView('lesson');
    pushLocation(
      editorHref('lesson', {
        courseId: course.id,
        moduleId: targetModuleId,
        lessonId: id,
      }),
    );
  }

  function goToCourse(selectedId: string) {
    if (savingRef.current || videoBusy || coverBusy) return;
    setCoverError('');
    setCourseId(selectedId);
    setModuleId('');
    setLessonId('');
    setView('course');
    pushLocation(editorHref('course', { courseId: selectedId }));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function goToLesson(selectedModuleId: string, selectedLessonId: string) {
    if (savingRef.current || videoBusy || coverBusy) return;
    setModuleId(selectedModuleId);
    setLessonId(selectedLessonId);
    setView('lesson');
    pushLocation(
      editorHref('lesson', {
        courseId,
        moduleId: selectedModuleId,
        lessonId: selectedLessonId,
      }),
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  return (
    <main className="next-admin" id="main-content" aria-busy={saving || videoBusy}>
      <LearnerHeader
        onOpenDashboard={openDashboard}
        dashboardActive={view === 'dashboard'}
        showClassroomTabs
      />
      <div className="next-admin-ribbon" role="note">
        <span className="next-admin-ribbon-badge">ADMIN</span>
        <span>แก้ไขและบันทึกฉบับร่าง แล้วเผยแพร่เมื่อพร้อม</span>
        <a href="/admin/next?view=student">ดูมุมนักเรียน ↗</a>
      </div>
      <div className="next-admin-toolbar">
        <div>
          <span className="next-admin-eyebrow">
            {shop.shortName} · จัดการจากหน้าที่นักเรียนเห็น
          </span>
          <h1>
            {view === 'dashboard'
              ? 'Dashboard'
              : view === 'catalog'
                ? 'คอร์สเรียน'
                : view === 'course'
                  ? 'รายละเอียดคอร์ส'
                  : 'บทเรียน'}
          </h1>
        </div>
        <div className="next-admin-toolbar-actions">
          {view === 'dashboard' ? (
            <span className="next-admin-dashboard-mode">ข้อมูลจากระบบห้องเรียน</span>
          ) : (
            <>
              <span className={dirty ? 'next-admin-unsaved' : 'next-admin-saved'}>
                {dirty ? '● ยังไม่บันทึก' : '✓ บันทึกแล้ว'}
              </span>
              <button
                className="next-admin-save"
                type="button"
                disabled={saving || videoBusy || coverBusy}
                onClick={() => void save()}
              >
                {saving ? 'กำลังบันทึก…' : 'บันทึกฉบับร่าง'}
              </button>
              {course && view !== 'catalog' && (
                <button
                  className="next-admin-publish"
                  type="button"
                  disabled={dirty || saving || videoBusy || coverBusy}
                  onClick={() =>
                    setConfirmAction({
                      title: 'เผยแพร่คอร์ส?',
                      label: course.title,
                      explanation: 'นักเรียนที่มีสิทธิ์จะเห็นเนื้อหาฉบับที่บันทึกนี้',
                      confirmLabel: 'เผยแพร่',
                      run: () => void publish(),
                    })
                  }
                >
                  เผยแพร่ให้นักเรียน
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {message && (
        <p className="next-admin-message" role="status">
          {message}
        </p>
      )}

      {view === 'dashboard' && <LmsNextDashboard courses={courses} onOpenCourses={backToCatalog} />}

      {view === 'catalog' && (
        <div className="next-admin-container" inert={saving || videoBusy}>
          <div className="next-admin-section-head">
            <div>
              <h2>คอร์สทั้งหมด</h2>
              <p>หน้ารวมคอร์สแบบเดียวกับที่นักเรียนเห็น พร้อมปุ่มจัดการเฉพาะ Admin</p>
            </div>
            <button className="next-admin-add" type="button" onClick={addCourse}>
              ＋ เพิ่มคอร์ส
            </button>
          </div>
          <div className="next-admin-course-grid">
            {courses.map((item) => (
              <article className="next-admin-course-card" key={item.id}>
                <div className="next-admin-course-cover">
                  {covers[item.id] ? (
                    <img
                      className="next-admin-cover-image"
                      src={covers[item.id]}
                      alt={`รูปปกคอร์ส ${item.title}`}
                    />
                  ) : (
                    <>
                      <span>{shop.shortName}</span>
                      <strong>{item.title}</strong>
                    </>
                  )}
                </div>
                <div className="next-admin-course-body">
                  <span className="next-admin-status">
                    {item.status === 'PUBLISHED'
                      ? item.visibility === 'LISTED'
                        ? 'เผยแพร่แล้ว · แสดงสาธารณะ'
                        : 'เผยแพร่แล้ว · ไม่แสดงสาธารณะ'
                      : 'ฉบับร่าง'}
                  </span>
                  <h3>{item.title}</h3>
                  <p>{item.subtitle || 'ยังไม่มีคำอธิบายสั้น ๆ'}</p>
                  <small>
                    {item.modules.length} หมวด ·{' '}
                    {item.modules.reduce((sum, section) => sum + section.lessons.length, 0)} บทเรียน
                  </small>
                  <div className="next-admin-card-actions">
                    <button type="button" onClick={() => goToCourse(item.id)}>
                      จัดการรายละเอียด →
                    </button>
                    <button
                      className="next-admin-danger-text"
                      type="button"
                      onClick={() =>
                        setConfirmAction({
                          label: `นำคอร์ส “${item.title}” ออกจากระบบเรียน`,
                          explanation:
                            'เมื่อกดบันทึก คอร์สนี้จะเข้าเรียนไม่ได้ทันที ไม่ต้องรอกดเผยแพร่ ประวัติการซื้อและการเรียนจะไม่ถูกลบ',
                          run: () => {
                            mutate((current) => current.filter((entry) => entry.id !== item.id));
                            setCovers((current) => {
                              const next = { ...current };
                              delete next[item.id];
                              return next;
                            });
                            setCoursePages((current) => {
                              const next = { ...current };
                              delete next[item.id];
                              return next;
                            });
                            if (courseId === item.id) setCourseId('');
                          },
                        })
                      }
                    >
                      ลบ
                    </button>
                  </div>
                </div>
              </article>
            ))}
            <button className="next-admin-new-card" type="button" onClick={addCourse}>
              <span>＋</span>
              <strong>เพิ่มคอร์สใหม่</strong>
              <small>สร้างการ์ดใหม่บนหน้ารวมคอร์ส</small>
            </button>
          </div>
        </div>
      )}

      {view === 'course' && course && (
        <div className="next-admin-container" inert={saving || videoBusy}>
          <button
            className="next-admin-back"
            type="button"
            disabled={coverBusy}
            onClick={backToCatalog}
          >
            ← คอร์สทั้งหมด
          </button>
          <div className="next-admin-course-layout">
            <div className="next-admin-cover">
              {covers[course.id] ? (
                <img
                  className="next-admin-cover-image"
                  src={covers[course.id]}
                  alt={`รูปปกคอร์ส ${course.title || 'ใหม่'}`}
                />
              ) : (
                <>
                  <span>{shop.shortName}</span>
                  <strong>{course.title || 'ชื่อคอร์สจะแสดงตรงนี้'}</strong>
                </>
              )}
              <div className="next-admin-cover-controls">
                <input
                  ref={coverInput}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  hidden
                  onChange={(event) => void chooseCover(event.target.files?.[0])}
                />
                <button
                  className="next-admin-cover-upload"
                  type="button"
                  disabled={coverBusy}
                  onClick={() => coverInput.current?.click()}
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
                    <path d="M4 7.5a2 2 0 0 1 2-2h2.4l1.2-1.6h4.8l1.2 1.6H18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-10Z" />
                    <circle cx="12" cy="12.5" r="3.2" />
                  </svg>
                  {coverBusy
                    ? 'กำลังเตรียมรูป…'
                    : covers[course.id]
                      ? 'เปลี่ยนรูปปก'
                      : 'เพิ่มรูปปก'}
                </button>
                {covers[course.id] && (
                  <button
                    className="next-admin-cover-remove"
                    type="button"
                    onClick={() => {
                      setCovers((current) => {
                        const next = { ...current };
                        delete next[course.id];
                        return next;
                      });
                      updateCourse((current) => ({ ...current, thumbnailMediaId: null }));
                      setMessage('เอารูปปกออกจากฉบับร่างแล้ว กดบันทึกเพื่อยืนยัน');
                    }}
                  >
                    ลบรูป
                  </button>
                )}
              </div>
            </div>
            <section className="next-admin-paper" aria-label="แก้รายละเอียดคอร์ส">
              <span className="next-admin-status">
                {draftCourse?.id === course.id
                  ? 'ยังไม่แสดงบนหน้ารวมคอร์ส'
                  : course.status === 'PUBLISHED'
                    ? 'เผยแพร่แล้ว'
                    : 'ฉบับร่าง'}
              </span>
              <h2>
                รายละเอียดคอร์ส <span className="next-admin-pencil">✎</span>
              </h2>
              <label>
                ชื่อคอร์ส
                <input
                  value={course.title}
                  placeholder="เช่น คอร์สตัวอย่างสำหรับผู้เริ่มต้น"
                  required
                  onChange={(event) =>
                    updateCourse((current) => ({ ...current, title: event.target.value }))
                  }
                />
              </label>
              <label>
                คำอธิบายสั้น
                <input
                  value={course.subtitle ?? ''}
                  placeholder="สรุปสิ่งที่นักเรียนจะได้ในหนึ่งบรรทัด"
                  required={draftCourse?.id === course.id}
                  onChange={(event) =>
                    updateCourse((current) => ({ ...current, subtitle: event.target.value }))
                  }
                />
              </label>
              <label>
                รายละเอียด
                <textarea
                  rows={4}
                  value={course.description}
                  placeholder="เล่าให้นักเรียนรู้ว่าคอร์สนี้เหมาะกับใคร และจะได้เรียนอะไร"
                  onChange={(event) =>
                    updateCourse((current) => ({ ...current, description: event.target.value }))
                  }
                />
              </label>
              <p className="next-admin-cover-help">
                รูปปก JPEG, PNG หรือ WebP ไม่เกิน 8 MB
                {' · รูปจะปรากฏกับนักเรียนหลังเผยแพร่'}
              </p>
              <>
                <RecentAuthPanel
                  summaryLabel="ยืนยันตัวตนสำหรับอัปโหลดสื่อ"
                  onVerified={() => setMessage('ยืนยันตัวตนแล้ว')}
                />
                <label>
                  การแสดงคอร์ส
                  <select
                    value={course.visibility}
                    onChange={(event) =>
                      updateCourse((current) => ({
                        ...current,
                        visibility: event.target.value as CourseTree['visibility'],
                      }))
                    }
                  >
                    <option value="UNLISTED">เฉพาะผู้มีสิทธิ์</option>
                    <option value="LISTED">แสดงในรายการคอร์สสาธารณะ</option>
                  </select>
                </label>
                <p className="next-admin-cover-help">
                  {course.visibility === 'UNLISTED'
                    ? 'คอร์สยังเปิดให้ผู้มีสิทธิ์เรียน แต่จะไม่แสดงบนหน้าแรกสำหรับผู้เยี่ยมชม'
                    : 'ผู้เยี่ยมชมจะเห็นรายละเอียดคอร์ส แต่บทเรียนยังต้องตรวจสิทธิ์ก่อนเข้าเรียน'}
                </p>
              </>
              {coverError && (
                <p className="next-admin-cover-error" role="alert">
                  {coverError}
                </p>
              )}
            </section>
            {draftCourse?.id !== course.id && (
              <>
                <CourseStorefrontPanel key={course.id} courseId={course.id} />
                <CourseFreePreviewPanel key={`free-${course.id}`} course={course} />
              </>
            )}
          </div>
          <LmsNextCoursePageEditor
            content={pageContent}
            onChange={updatePageContent}
            runtimeCourseId={draftCourse ? null : course.id}
          />
          <section className="next-admin-curriculum" aria-label="จัดการเนื้อหาคอร์ส">
            <div className="next-admin-section-head">
              <div>
                <h2>เนื้อหาคอร์ส</h2>
                <p>เพิ่มหมวดและบทเรียนได้จากตำแหน่งที่นักเรียนเห็นจริง</p>
              </div>
              <button className="next-admin-add" type="button" onClick={addModule}>
                ＋ เพิ่มหมวด
              </button>
            </div>
            {course.modules.map((section, index) => (
              <details
                className="next-admin-module"
                key={section.id}
                open={section.id === moduleId || undefined}
              >
                <summary>
                  <span>📁</span>
                  <strong>
                    {index + 1}. {section.title}
                  </strong>
                  <small>{section.lessons.length} บทเรียน</small>
                </summary>
                <div className="next-admin-module-body">
                  <div className="next-admin-block-actions">
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => reorderModule(index, -1)}
                    >
                      เลื่อนหมวดขึ้น ↑
                    </button>
                    <button
                      type="button"
                      disabled={index === course.modules.length - 1}
                      onClick={() => reorderModule(index, 1)}
                    >
                      เลื่อนหมวดลง ↓
                    </button>
                  </div>
                  <div className="next-admin-module-fields">
                    <label>
                      ชื่อหมวด
                      <input
                        value={section.title}
                        onChange={(event) => {
                          setModuleId(section.id);
                          updateCourse((current) => ({
                            ...current,
                            modules: current.modules.map((entry) =>
                              entry.id === section.id
                                ? { ...entry, title: event.target.value }
                                : entry,
                            ),
                          }));
                        }}
                      />
                    </label>
                    <button
                      className="next-admin-danger-text"
                      type="button"
                      onClick={() =>
                        setConfirmAction({
                          label: `ลบหมวด “${section.title}” และบทเรียนภายในจากฉบับร่าง`,
                          run: () =>
                            updateCourse((current) => ({
                              ...current,
                              modules: current.modules.filter((entry) => entry.id !== section.id),
                            })),
                        })
                      }
                    >
                      ลบหมวด
                    </button>
                  </div>
                  {section.lessons.map((entry, lessonIndex) => (
                    <div className="next-admin-lesson-row" key={entry.id}>
                      <span className="next-admin-lesson-dot">{lessonIndex + 1}</span>
                      <strong>{entry.title}</strong>
                      <button
                        type="button"
                        aria-label={`เลื่อน ${entry.title} ขึ้น`}
                        disabled={lessonIndex === 0}
                        onClick={() => reorderLesson(section.id, lessonIndex, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        aria-label={`เลื่อน ${entry.title} ลง`}
                        disabled={lessonIndex === section.lessons.length - 1}
                        onClick={() => reorderLesson(section.id, lessonIndex, 1)}
                      >
                        ↓
                      </button>
                      <button type="button" onClick={() => goToLesson(section.id, entry.id)}>
                        แก้บทเรียน →
                      </button>
                      <button
                        className="next-admin-danger-text"
                        type="button"
                        onClick={() =>
                          setConfirmAction({
                            label: `ลบบทเรียน “${entry.title}” จากฉบับร่าง`,
                            run: () =>
                              updateCourse((current) => ({
                                ...current,
                                modules: current.modules.map((item) =>
                                  item.id === section.id
                                    ? {
                                        ...item,
                                        lessons: item.lessons.filter((row) => row.id !== entry.id),
                                      }
                                    : item,
                                ),
                              })),
                          })
                        }
                      >
                        ลบ
                      </button>
                    </div>
                  ))}
                  <button
                    className="next-admin-inline-add"
                    type="button"
                    onClick={() => addLesson(section.id)}
                  >
                    ＋ เพิ่มบทเรียนในหมวดนี้
                  </button>
                </div>
              </details>
            ))}
            {!course.modules.length && (
              <div className="next-admin-empty">
                ยังไม่มีเนื้อหาคอร์ส เริ่มจากเพิ่มหมวดแรกได้เลย
              </div>
            )}
          </section>
        </div>
      )}

      {view === 'lesson' && course && module && lesson && (
        <div className="next-admin-container next-admin-lesson-layout">
          <aside className="next-admin-sidebar" aria-label="รายการบทเรียน">
            <button className="next-admin-back" type="button" onClick={() => goToCourse(course.id)}>
              ← รายละเอียดคอร์ส
            </button>
            <h2>{course.title}</h2>
            {course.modules.map((section) => (
              <div className="next-admin-sidebar-group" key={section.id}>
                <strong>{section.title}</strong>
                {section.lessons.map((entry) => (
                  <button
                    className={entry.id === lessonId ? 'is-active' : ''}
                    type="button"
                    key={entry.id}
                    onClick={() => goToLesson(section.id, entry.id)}
                  >
                    {entry.title}
                  </button>
                ))}
              </div>
            ))}
          </aside>
          <div className="next-admin-lesson-main">
            <div className="next-admin-lesson-heading">
              <div>
                <span className="next-admin-eyebrow">{module.title}</span>
                <h2>{lesson.title}</h2>
              </div>
              <span className="next-admin-status">แก้ไขบทเรียน</span>
            </div>
            dirty ? (<p role="note">บันทึกฉบับร่างก่อนเพิ่มหรือเปลี่ยนคลิป</p>
            ) : (
            <InlineLessonVideo
              key={lesson.id}
              lessonTitle={lesson.title}
              existingMediaId={lesson.videoMediaId}
              previewOnly={false}
              onBusyChange={setVideoBusy}
              onAttach={async (mediaId) => {
                applySaved(await runtime.attachVideo(course.id, lesson.id, mediaId));
              }}
            />
            )
            <section
              className="next-admin-paper next-admin-lesson-editor"
              inert={saving || videoBusy}
            >
              <h3>
                รายละเอียดบทเรียน <span className="next-admin-pencil">✎</span>
              </h3>
              <label>
                ชื่อบทเรียน
                <input
                  value={lesson.title}
                  onChange={(event) =>
                    updateLesson((current) => ({ ...current, title: event.target.value }))
                  }
                />
              </label>
              <label>
                คำเกริ่นสั้น ๆ
                <textarea
                  rows={2}
                  value={lesson.summary}
                  onChange={(event) =>
                    updateLesson((current) => ({ ...current, summary: event.target.value }))
                  }
                />
              </label>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={lesson.requiredForCompletion}
                  onChange={(event) =>
                    updateLesson((current) => ({
                      ...current,
                      requiredForCompletion: event.target.checked,
                    }))
                  }
                />{' '}
                นับบทนี้ในการเรียนจบคอร์ส
              </label>
              <div className="next-admin-section-head">
                <div>
                  <h3>เนื้อหาบทเรียน</h3>
                  <p>เพิ่มข้อความ หัวข้อ รายการ หรือลิงก์ได้ตรงนี้</p>
                </div>
              </div>
              <>
                {mediaError && (
                  <p role="alert">
                    {mediaError}{' '}
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => setMediaReload((n) => n + 1)}
                    >
                      ลองใหม่
                    </button>
                  </p>
                )}
                <LessonContentEditor
                  content={lesson.content}
                  images={images}
                  onChange={(content) => updateLesson((current) => ({ ...current, content }))}
                />
                <a href="/admin/next?view=media" target="_blank" rel="noreferrer">
                  เปิดคลังสื่อเพื่อเพิ่มรูปภาพ
                </a>
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => setMediaReload((n) => n + 1)}
                >
                  โหลดคลังรูปใหม่
                </button>
              </>
            </section>
          </div>
        </div>
      )}

      {confirmAction && (
        <div className="next-admin-modal-backdrop">
          <section
            className="next-admin-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="next-admin-confirm-title"
            ref={confirmRef}
            tabIndex={-1}
          >
            <h2 id="next-admin-confirm-title">{confirmAction.title ?? 'ยืนยันการลบ'}</h2>
            <p>{confirmAction.label}</p>
            <p>
              {confirmAction.explanation ??
                'รายการจะถูกนำออกเมื่อกดบันทึก ประวัติการเรียนเดิมยังเก็บไว้'}
            </p>
            <div>
              <button type="button" onClick={() => setConfirmAction(null)}>
                ยกเลิก
              </button>
              <button
                className="next-admin-delete"
                type="button"
                onClick={() => {
                  confirmAction.run();
                  setConfirmAction(null);
                }}
              >
                {confirmAction.confirmLabel ?? 'ลบออก'}
              </button>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
