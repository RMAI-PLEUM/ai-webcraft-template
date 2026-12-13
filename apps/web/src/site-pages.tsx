import type { LearningCourseSummary } from '@lms/contracts';
import { shop, type ThemeStructure } from '@lms/shop';
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';

import { courseExtras } from './course-art';
import {
  continueHref,
  CourseImage,
  CourseTile,
  courseHref,
  ProgressBar,
  SectionTitle,
} from './families/kit';
import { learningLocation } from './learning-location';
import { themeStructure } from './shop-layout';
import { SampleLabel, SiteFrame } from './SiteFrame';
import { useSavedItems } from './saved-items';
import {
  allCourses,
  useCourseTrees,
  useLearnerCatalog,
  type CatalogState,
  type CourseTrees,
} from './use-catalog';

export interface SitePageProps {
  /** Fixed data for tests and previews. */
  preview?: { catalog: CatalogState['catalog']; trees?: CourseTrees };
  structure?: ThemeStructure;
}

function PageHead({
  title,
  lead,
  sample = false,
  children,
}: {
  title: string;
  lead?: string;
  sample?: boolean;
  children?: ReactNode;
}) {
  return (
    <header className="kit-page-head">
      <div>
        <h1>{title}</h1>
        {lead && <p>{lead}</p>}
      </div>
      {sample && <SampleLabel />}
      {children}
    </header>
  );
}

export function CatalogNotice({ state }: { state: CatalogState }) {
  if (state.status === 'loading') return <p role="status">กำลังโหลดคอร์ส…</p>;
  if (state.status !== 'error') return null;
  if (state.shopOwner)
    return (
      <div className="kit-notice" role="status">
        <p>คุณเข้าสู่ระบบเป็นเจ้าของร้าน หน้านี้เป็นของนักเรียน</p>
        <a href="/classroom">จัดการคอร์ส</a>
        <a href="/admin/next?view=student">ดูมุมนักเรียน</a>
      </div>
    );
  return (
    <div className="kit-notice is-error" role="alert">
      <p>
        {state.errorCode === 401
          ? 'กรุณาเข้าสู่ระบบเพื่อดูคอร์สของคุณ'
          : 'โหลดคอร์สไม่สำเร็จ ตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง'}
      </p>
      {state.errorCode === 401 ? (
        <a href="/login">เข้าสู่ระบบ</a>
      ) : (
        <button type="button" className="secondary-button" onClick={state.reload}>
          ลองอีกครั้ง
        </button>
      )}
    </div>
  );
}

function categoryOf(course: LearningCourseSummary): string {
  return courseExtras(course.slug).category ?? 'ทั่วไป';
}

/** คอร์สทั้งหมด: every listed course with filters, in the template's card shape. */
export function AllCoursesPage({ preview, structure = themeStructure() }: SitePageProps) {
  const state = useLearnerCatalog(preview?.catalog);
  const [owner, setOwner] = useState<'all' | 'mine' | 'new'>('all');
  const [category, setCategory] = useState('ทั้งหมด');
  const [query, setQuery] = useState('');
  const courses = allCourses(state.catalog);
  const categories = ['ทั้งหมด', ...new Set(courses.map(categoryOf))];
  const visible = courses.filter(
    (course) =>
      (owner === 'all' || (owner === 'mine') === course.access.allowed) &&
      (category === 'ทั้งหมด' || categoryOf(course) === category) &&
      `${course.title} ${course.subtitle ?? ''} ${course.description}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <SiteFrame className="kit-site-page">
      <div className="kit-page">
        <PageHead title="คอร์สทั้งหมด" lead={shop.tagline} />
        <div className="kit-filters">
          <div role="group" aria-label="กรองตามสถานะ" className="kit-chips">
            {(
              [
                ['all', 'ทั้งหมด'],
                ['mine', 'คอร์สของฉัน'],
                ['new', 'ยังไม่ได้ลงทะเบียน'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={owner === value}
                onClick={() => setOwner(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div role="group" aria-label="กรองตามหมวด" className="kit-chips">
            {categories.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={category === value}
                onClick={() => setCategory(value)}
              >
                {value}
              </button>
            ))}
          </div>
          <label className="kit-search">
            <span className="sr-only">ค้นหาคอร์ส</span>
            <input
              type="search"
              value={query}
              placeholder="ค้นหาคอร์ส"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        </div>
        <CatalogNotice state={state} />
        <div className={`kit-grid kit-grid-${structure.card}`}>
          {visible.map((course) => (
            <CourseTile key={course.id} course={course} card={structure.card} />
          ))}
        </div>
        {state.status === 'ready' && !visible.length && (
          <p className="kit-empty-line">ไม่พบคอร์สที่ตรงกับตัวกรอง</p>
        )}
      </div>
    </SiteFrame>
  );
}

/** คอร์สของฉัน: owned courses split into in progress and finished. */
export function MyCoursesPage({ preview, structure = themeStructure() }: SitePageProps) {
  const state = useLearnerCatalog(preview?.catalog);
  const owned = state.catalog.active;
  const finished = owned.filter((course) => course.progress?.currentRevisionCompleted);
  const learning = owned.filter((course) => !course.progress?.currentRevisionCompleted);
  const tile = (course: LearningCourseSummary) => (
    <CourseTile
      key={course.id}
      course={course}
      card={structure.card}
      extra={
        <p className="course-tile-actions">
          {course.progress?.currentRevisionCompleted ? (
            <a href={`/certificates/${encodeURIComponent(course.slug)}`}>ดูใบประกาศนียบัตร</a>
          ) : (
            <a href={continueHref(course)}>เรียนต่อ →</a>
          )}
        </p>
      }
    />
  );
  return (
    <SiteFrame className="kit-site-page">
      <div className="kit-page">
        <PageHead title="คอร์สของฉัน" lead={`${owned.length} คอร์สในบัญชีนี้`} />
        <CatalogNotice state={state} />
        <SectionTitle>กำลังเรียน</SectionTitle>
        {learning.length ? (
          <div className={`kit-grid kit-grid-${structure.card}`}>{learning.map(tile)}</div>
        ) : (
          <p className="kit-empty-line">ไม่มีคอร์สที่กำลังเรียน</p>
        )}
        <SectionTitle>เรียนจบแล้ว</SectionTitle>
        {finished.length ? (
          <div className={`kit-grid kit-grid-${structure.card}`}>{finished.map(tile)}</div>
        ) : (
          <p className="kit-empty-line">
            ยังไม่มีคอร์สที่เรียนจบ เรียนให้ครบทุกบทเพื่อรับใบประกาศนียบัตร
          </p>
        )}
        {!owned.length && state.status === 'ready' && (
          <p>
            ยังไม่มีคอร์สในบัญชีนี้ <a href="/courses">ดูคอร์สทั้งหมด</a>
          </p>
        )}
      </div>
    </SiteFrame>
  );
}

export interface SearchResult {
  kind: 'course' | 'lesson';
  title: string;
  detail: string;
  href: string;
}

/** Searches course titles and descriptions, plus lesson titles of owned courses. */
export function searchCatalog(
  courses: LearningCourseSummary[],
  trees: CourseTrees,
  query: string,
): SearchResult[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const results: SearchResult[] = [];
  for (const course of courses) {
    if (
      `${course.title} ${course.subtitle ?? ''} ${course.description} ${categoryOf(course)}`
        .toLocaleLowerCase()
        .includes(needle)
    )
      results.push({
        kind: 'course',
        title: course.title,
        detail: course.subtitle ?? course.description,
        href: courseHref(course),
      });
  }
  for (const { course } of Object.values(trees))
    for (const module of course.modules)
      for (const lesson of module.lessons)
        if (`${lesson.title} ${lesson.summary}`.toLocaleLowerCase().includes(needle))
          results.push({
            kind: 'lesson',
            title: lesson.title,
            detail: `${course.title} · ${module.title}`,
            href: learningLocation(course.slug, lesson.id),
          });
  return results;
}

function initialQuery(): string {
  try {
    return new URLSearchParams(window.location.search).get('q') ?? '';
  } catch {
    return '';
  }
}

/** ค้นหา: live search over courses and lessons. */
export function SearchPage({ preview }: SitePageProps) {
  const state = useLearnerCatalog(preview?.catalog);
  const trees = useCourseTrees(state.catalog.active, preview?.trees);
  const [query, setQuery] = useState(initialQuery);
  const results = useMemo(
    () => searchCatalog(allCourses(state.catalog), trees, query),
    [state.catalog, trees, query],
  );
  function update(value: string) {
    setQuery(value);
    const url = new URL(window.location.href);
    if (value.trim()) url.searchParams.set('q', value);
    else url.searchParams.delete('q');
    window.history.replaceState(null, '', url.pathname + url.search);
  }
  return (
    <SiteFrame className="kit-site-page">
      <div className="kit-page kit-narrow">
        <PageHead title="ค้นหา" lead="ค้นหาคอร์สและบทเรียน" />
        <form
          className="kit-search is-large"
          role="search"
          onSubmit={(event) => event.preventDefault()}
        >
          <label>
            <span className="sr-only">คำค้นหา</span>
            <input
              type="search"
              value={query}
              placeholder="เช่น แสง, แป้ง, เสียง"
              onChange={(event) => update(event.target.value)}
            />
          </label>
        </form>
        <CatalogNotice state={state} />
        {query.trim() && (
          <p className="kit-count" role="status">
            พบ {results.length} รายการ
          </p>
        )}
        <ol className="kit-results">
          {results.map((result) => (
            <li key={`${result.kind}:${result.href}`}>
              <a href={result.href}>
                <small>{result.kind === 'course' ? 'คอร์ส' : 'บทเรียน'}</small>
                <strong>{result.title}</strong>
                <span>{result.detail}</span>
              </a>
            </li>
          ))}
        </ol>
      </div>
    </SiteFrame>
  );
}

interface SampleNotification {
  id: string;
  title: string;
  body: string;
  href: string;
  when: string;
}

/** Sample notifications built from the learner's real catalog. */
export function sampleNotifications(courses: LearningCourseSummary[]): SampleNotification[] {
  const items: SampleNotification[] = [];
  const owned = courses.filter((course) => course.access.allowed);
  const learning = owned.find((course) => !course.progress?.currentRevisionCompleted);
  if (learning)
    items.push({
      id: 'continue',
      title: `เรียนต่อ: ${learning.title}`,
      body: `คุณเรียนไปแล้ว ${learning.progress?.percent ?? 0}% บทถัดไปรออยู่`,
      href: continueHref(learning),
      when: 'วันนี้',
    });
  items.push({
    id: 'reply',
    title: 'ทีมงานตอบความคิดเห็นของคุณ',
    body: 'มีคำตอบใหม่ในชุมชน',
    href: '/community',
    when: 'เมื่อวาน',
  });
  const fresh = courses.find((course) => !course.access.allowed);
  if (fresh)
    items.push({
      id: 'new-course',
      title: `คอร์สใหม่: ${fresh.title}`,
      body: fresh.subtitle ?? fresh.description,
      href: courseHref(fresh),
      when: '3 วันก่อน',
    });
  const done = owned.find((course) => course.progress?.currentRevisionCompleted);
  items.push({
    id: 'certificate',
    title: done ? `ใบประกาศนียบัตรพร้อมแล้ว: ${done.title}` : 'ใบประกาศนียบัตรของคุณ',
    body: done ? 'ดาวน์โหลดหรือพิมพ์ได้ทันที' : 'เรียนให้ครบทุกบทเพื่อรับใบประกาศนียบัตร',
    href: done ? `/certificates/${encodeURIComponent(done.slug)}` : '/certificates',
    when: 'สัปดาห์นี้',
  });
  items.push({
    id: 'live',
    title: 'ไลฟ์ถาม-ตอบสด',
    body: 'ดูวันเวลาในปฏิทินชุมชน',
    href: '/community/calendar',
    when: 'สัปดาห์นี้',
  });
  return items;
}

/** การแจ้งเตือน (sample list). */
export function NotificationsPage({ preview }: SitePageProps) {
  const state = useLearnerCatalog(preview?.catalog);
  const items = sampleNotifications(allCourses(state.catalog));
  const [read, setRead] = useState<Set<string>>(() => new Set());
  return (
    <SiteFrame className="kit-site-page">
      <div className="kit-page kit-narrow">
        <PageHead title="การแจ้งเตือน" sample>
          <button
            type="button"
            className="secondary-button"
            onClick={() => setRead(new Set(items.map((item) => item.id)))}
          >
            อ่านทั้งหมดแล้ว
          </button>
        </PageHead>
        <ul className="kit-notifications">
          {items.map((item, index) => (
            <li key={item.id} data-unread={(!read.has(item.id) && index < 2) || undefined}>
              <a
                href={item.href}
                onClick={() => setRead((current) => new Set(current).add(item.id))}
              >
                <strong>{item.title}</strong>
                <span>{item.body}</span>
                <small>{item.when}</small>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </SiteFrame>
  );
}

/** Bookmark toggle for a course or lesson (saved in this browser). */
export function SaveButton({
  courseSlug,
  lessonId,
  title,
  compact = false,
}: {
  courseSlug: string;
  lessonId?: string;
  title: string;
  compact?: boolean;
}) {
  const { isSaved, toggle } = useSavedItems();
  const saved = isSaved({ courseSlug, ...(lessonId ? { lessonId } : {}) });
  return (
    <button
      type="button"
      className={`kit-save${compact ? ' is-compact' : ''}`}
      aria-pressed={saved}
      aria-label={saved ? `เลิกบันทึก ${title}` : `บันทึก ${title}`}
      onClick={() =>
        toggle({
          kind: lessonId ? 'lesson' : 'course',
          courseSlug,
          title,
          ...(lessonId ? { lessonId } : {}),
        })
      }
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <path
          d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1Z"
          fill={saved ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      </svg>
      {!compact && (saved ? 'บันทึกแล้ว' : 'บันทึก')}
    </button>
  );
}

/** รายการที่บันทึกไว้ (bookmarks kept in this browser). */
export function SavedPage() {
  const { items, toggle } = useSavedItems();
  return (
    <SiteFrame className="kit-site-page">
      <div className="kit-page kit-narrow">
        <PageHead
          title="รายการที่บันทึกไว้"
          lead="คอร์สและบทเรียนที่คุณกดบันทึกไว้ เก็บอยู่ในเบราว์เซอร์นี้"
        />
        {items.length ? (
          <ul className="kit-results">
            {items.map((item) => (
              <li key={`${item.courseSlug}#${item.lessonId ?? ''}`}>
                <a
                  href={
                    item.lessonId
                      ? learningLocation(item.courseSlug, item.lessonId)
                      : courseHref({ slug: item.courseSlug })
                  }
                >
                  <small>{item.kind === 'course' ? 'คอร์ส' : 'บทเรียน'}</small>
                  <strong>{item.title}</strong>
                </a>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => toggle(item)}
                  aria-label={`ลบ ${item.title} ออกจากรายการ`}
                >
                  ลบ
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="kit-empty">
            <p>
              ยังไม่มีรายการที่บันทึกไว้ กดปุ่ม “บันทึก” ในหน้าคอร์สหรือบทเรียนเพื่อเก็บไว้ดูทีหลัง
            </p>
            <a className="primary-button" href="/courses">
              ดูคอร์สทั้งหมด
            </a>
          </div>
        )}
      </div>
    </SiteFrame>
  );
}

const FAQ: Array<[string, string]> = [
  [
    'ซื้อคอร์สแล้วเข้าเรียนอย่างไร',
    'ระบบส่งอีเมลเปิดใช้งานไปที่อีเมลที่ใช้ซื้อ กดลิงก์ในอีเมลเพื่อตั้งรหัสผ่าน แล้วเข้าสู่ระบบเพื่อเรียนได้ทันที',
  ],
  [
    'ไม่ได้รับอีเมลเปิดใช้งาน',
    'ตรวจในโฟลเดอร์จดหมายขยะ หรือขอส่งลิงก์ใหม่ได้ที่หน้าเข้าสู่ระบบ หากยังไม่ได้รับ ติดต่อเราพร้อมอีเมลที่ใช้ซื้อ',
  ],
  [
    'เรียนได้นานแค่ไหน',
    'เรียนได้ตามระยะเวลาที่ระบุในหน้าคอร์ส ดูวันหมดสิทธิ์ได้ที่หน้าภาพรวมบัญชี',
  ],
  ['ดูบนมือถือได้ไหม', 'ได้ทุกบท ระบบจำตำแหน่งวิดีโอล่าสุดให้เรียนต่อได้จากทุกอุปกรณ์'],
  [
    'ได้ใบประกาศนียบัตรเมื่อไร',
    'เมื่อเรียนครบทุกบทหลักของคอร์ส ใบประกาศจะแสดงที่หน้าใบประกาศนียบัตร',
  ],
  ['ลืมรหัสผ่าน', 'กด “ลืมรหัสผ่าน?” ที่หน้าเข้าสู่ระบบ ระบบจะส่งลิงก์ตั้งรหัสใหม่ทางอีเมล'],
];

/** ช่วยเหลือ / FAQ. */
export function HelpPage() {
  return (
    <SiteFrame className="kit-site-page">
      <div className="kit-page kit-narrow">
        <PageHead title="ช่วยเหลือ" lead="คำถามที่พบบ่อย" sample />
        <div className="kit-faq">
          {FAQ.map(([question, answer]) => (
            <details key={question}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
        <p>
          ไม่พบคำตอบที่ต้องการ? <a href="/contact">ติดต่อเรา</a>
        </p>
      </div>
    </SiteFrame>
  );
}

/** ติดต่อเรา: the form is simulated; the email link is real (shop.config.json). */
export function ContactPage() {
  const [sent, setSent] = useState(false);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSent(true);
  }
  return (
    <SiteFrame className="kit-site-page">
      <div className="kit-page kit-narrow">
        <PageHead title="ติดต่อเรา" lead="ตอบกลับภายใน 1 วันทำการ" sample />
        {sent ? (
          <div className="kit-notice" role="status">
            <p>ส่งข้อความแล้ว (ตัวอย่าง ยังไม่ได้ส่งจริง) หากเร่งด่วนส่งอีเมลถึงเราได้โดยตรง</p>
            <button type="button" className="secondary-button" onClick={() => setSent(false)}>
              ส่งข้อความอีกครั้ง
            </button>
          </div>
        ) : (
          <form className="kit-form" onSubmit={submit}>
            <label>
              ชื่อ
              <input name="name" required autoComplete="name" />
            </label>
            <label>
              อีเมล
              <input name="email" type="email" required autoComplete="email" />
            </label>
            <label>
              เรื่องที่ต้องการติดต่อ
              <textarea name="message" required rows={5} />
            </label>
            <button type="submit" className="primary-button">
              ส่งข้อความ
            </button>
          </form>
        )}
        <p>
          อีเมล: <a href={`mailto:${shop.legal.contactEmail}`}>{shop.legal.contactEmail}</a>
        </p>
      </div>
    </SiteFrame>
  );
}

function certificateDate(course: LearningCourseSummary): string {
  const done = course.progress?.historicalCompletion?.completedAt ?? course.progress?.lastViewedAt;
  return new Date(done ?? Date.now()).toLocaleDateString('th-TH', { dateStyle: 'long' });
}

/** ใบประกาศนียบัตร: finished courses get a printable certificate (simulated design). */
export function CertificatesPage({
  preview,
  slug = null,
}: SitePageProps & { slug?: string | null }) {
  const state = useLearnerCatalog(preview?.catalog);
  const owned = state.catalog.active;
  const finished = owned.filter((course) => course.progress?.currentRevisionCompleted);
  const selected = owned.find((course) => course.slug === slug) ?? finished[0] ?? owned[0] ?? null;
  const earned = Boolean(selected?.progress?.currentRevisionCompleted);
  return (
    <SiteFrame className="kit-site-page">
      <div className="kit-page">
        <PageHead title="ใบประกาศนียบัตร" lead="ได้รับเมื่อเรียนครบทุกบทหลักของคอร์ส" sample />
        <div className="kit-cert-layout">
          <ul className="kit-cert-list">
            {owned.map((course) => (
              <li key={course.id}>
                <a
                  href={`/certificates/${encodeURIComponent(course.slug)}`}
                  aria-current={course.slug === selected?.slug ? 'page' : undefined}
                >
                  <strong>{course.title}</strong>
                  <small>
                    {course.progress?.currentRevisionCompleted
                      ? 'ได้รับแล้ว'
                      : `เรียนแล้ว ${course.progress?.percent ?? 0}%`}
                  </small>
                </a>
              </li>
            ))}
          </ul>
          {selected ? (
            <figure className="kit-certificate" data-earned={earned || undefined}>
              {!earned && <SampleLabel>ตัวอย่าง · ยังเรียนไม่ครบ</SampleLabel>}
              <small>{shop.shopName}</small>
              <h2>ใบประกาศนียบัตร</h2>
              <p>มอบให้แก่ผู้เรียนที่ผ่านการเรียนคอร์ส</p>
              <strong>{selected.title}</strong>
              <p>
                ออกให้วันที่ {certificateDate(selected)} · ผู้สอน {shop.instructor.name}
              </p>
              {earned ? (
                <button type="button" className="primary-button" onClick={() => window.print()}>
                  พิมพ์หรือบันทึกเป็น PDF
                </button>
              ) : (
                <a className="primary-button" href={continueHref(selected)}>
                  เรียนต่อให้ครบ
                </a>
              )}
            </figure>
          ) : (
            <p className="kit-empty-line">
              ยังไม่มีคอร์สในบัญชีนี้ <a href="/courses">ดูคอร์สทั้งหมด</a>
            </p>
          )}
        </div>
      </div>
    </SiteFrame>
  );
}

/** Course art strip used by family pages to show a course with its progress. */
export function CourseProgressStrip({ course }: { course: LearningCourseSummary }) {
  return (
    <a className="kit-strip" href={continueHref(course)}>
      <CourseImage course={course} shape="landscape" />
      <span>
        <strong>{course.title}</strong>
        {course.progress && <ProgressBar percent={course.progress.percent} />}
      </span>
    </a>
  );
}
