import { useEffect, useMemo, useState } from 'react';

import { shop } from '@lms/shop';

import { PublicSiteHeader } from './PublicSiteHeader';
import {
  allCategories,
  catalogCategories,
  discountPercent,
  filterCatalog,
  priceLabel,
  publicCourseArtUrl,
  type PublicCatalogCourse,
} from './public-catalog';

export function CoursePrice({ course }: { course: PublicCatalogCourse }) {
  if (course.comingSoon) return <span className="next-store-soon">เร็ว ๆ นี้</span>;
  if (course.price == null) return null;
  const discount = discountPercent(course);
  return (
    <span className="next-store-price">
      <strong>{priceLabel(course.price)}</strong>
      {discount !== null && course.compareAtPrice != null && (
        <s aria-label={`ราคาเต็ม ${priceLabel(course.compareAtPrice)}`}>
          {priceLabel(course.compareAtPrice)}
        </s>
      )}
    </span>
  );
}

function StoreCard({ course }: { course: PublicCatalogCourse }) {
  const [coverFailed, setCoverFailed] = useState(false);
  const detailHref = `/courses/${encodeURIComponent(course.slug)}`;
  const discount = discountPercent(course);
  const coverUrl = publicCourseArtUrl(course);
  const showCover = coverUrl !== null && !coverFailed;
  return (
    <article className="next-store-card">
      <a className="next-store-cover" href={detailHref} tabIndex={-1} aria-hidden="true">
        {showCover ? (
          <img src={coverUrl} alt="" loading="lazy" onError={() => setCoverFailed(true)} />
        ) : (
          <span className="next-store-cover-fallback">
            <span>{shop.shortName}</span>
          </span>
        )}
        {course.badge && <span className="next-store-badge">{course.badge}</span>}
      </a>
      {discount !== null && <span className="next-store-discount">ลด {discount}%</span>}
      <div className="next-store-body">
        {course.category && <span className="next-store-category">{course.category}</span>}
        <h3>
          <a href={detailHref}>{course.title}</a>
        </h3>
        <p>{course.subtitle || course.description}</p>
        <div className="next-store-footer">
          <CoursePrice course={course} />
          <a className="next-store-more" href={detailHref}>
            ดูรายละเอียด
          </a>
        </div>
      </div>
    </article>
  );
}

export function PublicDiscovery() {
  const [courses, setCourses] = useState<PublicCatalogCourse[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [canRegister, setCanRegister] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(allCategories);

  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/public/courses', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('CATALOG_UNAVAILABLE');
        return response.json() as Promise<{ courses: PublicCatalogCourse[] }>;
      })
      .then((result) => {
        if (!controller.signal.aborted) {
          setCourses(result.courses);
          setState('ready');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setState('error');
      });
    void fetch('/api/account/recovery-config', { cache: 'no-store', signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((result: { freeRegistrationEnabled?: boolean } | null) => {
        if (!controller.signal.aborted) setCanRegister(result?.freeRegistrationEnabled === true);
      })
      .catch(() => setCanRegister(false));
    return () => controller.abort();
  }, []);

  const categories = useMemo(() => catalogCategories(courses), [courses]);
  const visible = useMemo(
    () => filterCatalog(courses, query, category),
    [courses, query, category],
  );

  return (
    <main className="next-discovery next-store">
      <PublicSiteHeader
        active="courses"
        loginHref="/login?next=%2Fcourses"
        canRegister={canRegister}
      />
      <div className="next-discovery-inner">
        <section className="next-store-head" aria-labelledby="next-store-title">
          <h1 id="next-store-title">คอร์ส</h1>
          <label className="next-store-search">
            <span className="sr-only">ค้นหาคอร์ส</span>
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="search"
              placeholder="ค้นหาคอร์ส…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {categories.length > 0 && (
            <div className="next-store-filters" role="group" aria-label="หมวดคอร์ส">
              {[allCategories, ...categories].map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={category === item}
                  onClick={() => setCategory(item)}
                >
                  {item}
                </button>
              ))}
            </div>
          )}
        </section>
        <section className="next-discovery-section" aria-label="รายการคอร์ส">
          {state === 'loading' && <p role="status">กำลังโหลดคอร์ส…</p>}
          {state === 'error' && <p role="alert">โหลดรายการคอร์สไม่ได้ กรุณาลองใหม่ภายหลัง</p>}
          {state === 'ready' && courses.length === 0 && <p>ยังไม่มีคอร์สที่เปิดให้ดูในขณะนี้</p>}
          {state === 'ready' && courses.length > 0 && visible.length === 0 && (
            <p role="status">ไม่พบคอร์สที่ตรงกับการค้นหา</p>
          )}
          {state === 'ready' && visible.length > 0 && (
            <div className="next-store-grid">
              {visible.map((course) => (
                <StoreCard course={course} key={course.slug} />
              ))}
            </div>
          )}
        </section>
      </div>
      <footer className="next-discovery-legal" aria-label="ข้อมูลบริการ">
        <a href="/privacy">นโยบายความเป็นส่วนตัว</a>
        <a href="/terms">ข้อกำหนดการใช้บริการ</a>
      </footer>
    </main>
  );
}
