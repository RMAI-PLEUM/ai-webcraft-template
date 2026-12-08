import { readFileSync } from 'node:fs';

import { themes } from '@lms/shop';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { demoCatalog, demoContinueLessonId, demoCourse } from '../demo-course';
import { familyOf } from '../shop-layout';
import { familyKit } from './index';
import { OriginalClassroom, OriginalCoursePage, OriginalHome } from './original';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

beforeEach(() =>
  vi.stubGlobal('window', {
    location: { pathname: '/', search: '', href: 'https://shop.example.test/' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    addEventListener() {},
    removeEventListener() {},
  }),
);
afterEach(() => vi.unstubAllGlobals());

const theme = themes.F1;
const progress = demoCatalog.active[0]!.progress!;
const noop = () => undefined;

describe('F: ต้นฉบับ family (F1 คลาสสิก)', () => {
  it('is the original LMS design: one variant, black and white, light first', () => {
    expect(theme.family).toMatchObject({ id: 'F', name: 'ต้นฉบับ' });
    expect(theme.variant).toMatchObject({ id: '1', name: 'คลาสสิก' });
    expect(theme.tokens.scheme).toBe('light');
    expect(theme.tokens.light).toMatchObject({
      page: '#ffffff',
      ink: '#171717',
      muted: '#595959',
      line: '#e8e8e8',
      soft: '#f5f5f5',
      accent: '#171717',
    });
    expect(theme.tokens.dark).toMatchObject({ page: '#171717', surface: '#242424' });
    expect(familyOf(theme)).toBe('F');
    expect(familyKit('F')).toMatchObject({
      Home: OriginalHome,
      CoursePage: OriginalCoursePage,
      Classroom: OriginalClassroom,
    });
  });

  it('home is the original คอร์สเรียน page: search, filters and course cards', () => {
    const html = renderToStaticMarkup(
      createElement(OriginalHome, {
        catalog: demoCatalog,
        trees: {},
        status: 'ready',
        structure: theme.structure,
        onOpen: noop,
      }),
    );
    expect(html).toContain('<h1>คอร์สเรียน</h1>');
    expect(html).toContain('placeholder="ชื่อคอร์สหรือหัวข้อ"');
    for (const label of ['ทั้งหมด', 'คอร์สของฉัน', 'สำรวจคอร์ส'])
      expect(html).toContain(`>${label}</button>`);
    expect(html).toContain('class="course-card-grid"');
    expect(html).toContain('class="catalog-card"');
    expect(html).toContain('พร้อมเข้าเรียน');
    expect(html).toContain('คอร์สเพิ่มเติม');
  });

  it('course page is the original course overview, classroom the classic layout', () => {
    const page = renderToStaticMarkup(
      createElement(OriginalCoursePage, {
        course: demoCourse,
        progress,
        structure: theme.structure,
        onBack: noop,
        onStart: noop,
      }),
    );
    expect(page).toContain('class="next-overview"');
    expect(page).toContain('next-primary-action');
    const room = renderToStaticMarkup(
      createElement(OriginalClassroom, {
        course: demoCourse,
        initialLessonId: demoContinueLessonId,
        structure: theme.structure,
        onBack: noop,
        onOpenStudio: null,
      }),
    );
    expect(room).toContain('data-family="F"');
    expect(room).toContain('class="course-sidebar');
    expect(room).toContain('role="separator"');
  });

  it('frames card art at 3:2 so a designed title is never cropped', () => {
    const css = readFileSync('apps/web/src/families/original.css', 'utf8');
    expect(css).toMatch(/\.catalog-card-art\.has-cover \{[^}]*aspect-ratio: 3 \/ 2;/);
    expect(readFileSync('apps/web/src/families/families.css', 'utf8')).toContain(
      "@import './original.css';",
    );
  });

  it('on a phone a closed course menu takes no space above the lesson', () => {
    const css = readFileSync('apps/web/src/lms-next.css', 'utf8');
    expect(css).toMatch(
      /@media \(max-width: 767px\) \{[^@]*\.course-sidebar:not\(\.is-open\) \{\s*display: none;/,
    );
  });
});
