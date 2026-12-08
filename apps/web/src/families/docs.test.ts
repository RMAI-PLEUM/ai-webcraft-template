import type { LearningCourseResponse } from '@lms/contracts';
import { readFileSync } from 'node:fs';
import { themes, type ThemeCode } from '@lms/shop';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { demoCatalog, demoContinueLessonId, demoCourse } from '../demo-course';
import { DocsClassroom, DocsCoursePage, DocsHome } from './docs';
import { familyKit } from './index';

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

const progress = demoCatalog.active[0]!.progress!;
const trees: Record<string, LearningCourseResponse> = {
  [demoCourse.slug]: { access: demoCatalog.active[0]!.access, course: demoCourse, progress },
};
const noop = () => undefined;

function home(code: ThemeCode) {
  return renderToStaticMarkup(
    createElement(DocsHome, {
      catalog: demoCatalog,
      trees,
      status: 'ready',
      structure: themes[code].structure,
      onOpen: noop,
      onContinue: noop,
      onOpenLesson: noop,
    }),
  );
}

function coursePage(code: ThemeCode) {
  return renderToStaticMarkup(
    createElement(DocsCoursePage, {
      course: demoCourse,
      progress,
      structure: themes[code].structure,
      onBack: noop,
      onStart: noop,
    }),
  );
}

function classroom(code: ThemeCode) {
  return renderToStaticMarkup(
    createElement(DocsClassroom, {
      course: demoCourse,
      initialLessonId: demoContinueLessonId,
      structure: themes[code].structure,
      onBack: noop,
      onOpenStudio: null,
    }),
  );
}

describe('C: เอกสาร family', () => {
  it('is the kit for every C template', () => {
    for (const code of ['C1', 'C2', 'C3', 'C4'] as const) {
      expect(familyKit(themes[code].family.id).Home).toBe(DocsHome);
    }
    expect(familyKit('C').Classroom).toBe(DocsClassroom);
  });

  it('C1 is a page with a banner, a page icon and a gallery database', () => {
    const html = home('C1');
    expect(html).toContain('doc-head has-banner');
    expect(html).toContain('doc-page-icon');
    expect(html).toContain('class="doc-gallery"');
    expect(html).not.toContain('class="doc-table"');
  });

  it('shows the whole course art in the banner, never cropped to the strip', () => {
    for (const code of ['C1', 'C2', 'C3'] as const) {
      const html = home(code);
      expect(html).toMatch(
        /<div class="doc-banner">(<img class="doc-banner-backdrop"[^>]*>)?<span class="course-image[^"]*doc-banner-art"/,
      );
    }
    const css = readFileSync('apps/web/src/families/docs.css', 'utf8');
    expect(css).toMatch(/\.doc-banner \.doc-banner-art img \{\s*object-fit: contain;/);
    expect(css).toMatch(/\.doc-banner \.doc-banner-art \{[^}]*aspect-ratio: 3 \/ 2;/);
    expect(css).not.toMatch(/\.doc-banner[^{]*img \{[^}]*object-position: 50% 88%/);
  });

  it('C2 is a table with a table / board switch that starts on the table', () => {
    const html = home('C2');
    expect(html).toContain('class="doc-table"');
    expect(html).toMatch(/aria-pressed="true"[^>]*>ตาราง</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>บอร์ด</);
  });

  it('C3 groups lessons on a board by progress', () => {
    const html = home('C3');
    expect(html).toContain('บทเรียนตามความคืบหน้า');
    for (const column of ['ยังไม่เริ่ม', 'กำลังเรียน', 'เรียนจบ']) expect(html).toContain(column);
    expect(html).toContain('doc-board-card');
  });

  it('C4 is one long document with toggles and an on-this-page outline', () => {
    const html = home('C4');
    expect(html).toContain('aria-label="ในหน้านี้"');
    expect(html).toContain('doc-toggles');
    expect(html).not.toContain('doc-database');
  });

  it('course page lists properties, and lessons as a table, board or toggles', () => {
    const html = coursePage('C1');
    for (const label of ['สถานะ', 'ความคืบหน้า', 'ระยะเวลา', 'ผู้สอน']) {
      expect(html).toContain(`<dt>${label}</dt>`);
    }
    expect(html).toContain('doc-toggles');
    expect(coursePage('C2')).toContain('class="doc-table"');
    expect(coursePage('C3')).toContain('doc-board-card');
    for (const lesson of demoCourse.modules[0]!.lessons) expect(html).toContain(lesson.title);
  });

  it('classroom keeps the course outline and can hide it, with a callout and to-dos', () => {
    const html = classroom('C2');
    expect(html).toContain('next-collapse-button');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('doc-callout');
    expect(html).toContain('type="checkbox"');
  });

  it('C4 classroom is a single page with its own outline instead of a sidebar', () => {
    const html = classroom('C4');
    expect(html).toContain('aria-label="ในหน้านี้"');
    expect(html).toContain('บทอื่นในคอร์สนี้');
    expect(html).not.toContain('next-collapse-button');
  });
});
