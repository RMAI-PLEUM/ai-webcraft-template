import type { LearningCourseResponse } from '@lms/contracts';
import { themes, type ThemeCode } from '@lms/shop';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { demoCatalog, demoContinueLessonId, demoCourse } from '../demo-course';
import { familyKit } from './index';
import { lessonItems, newestLessons } from './kit';
import { StreamingClassroom, StreamingCoursePage, StreamingHome } from './streaming';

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

function home(code: ThemeCode, catalog = demoCatalog) {
  return renderToStaticMarkup(
    createElement(StreamingHome, {
      catalog,
      trees,
      status: 'ready',
      structure: themes[code].structure,
      onOpen: noop,
      onContinue: noop,
      onOpenLesson: noop,
    }),
  );
}

describe('A: สตรีมมิ่ง family', () => {
  it('is the kit for every A template', () => {
    expect(familyKit('A').Home).toBe(StreamingHome);
    expect(familyKit('A').Classroom).toBe(StreamingClassroom);
  });

  it('A1 opens with a billboard and play / details buttons, then 16:9 rows', () => {
    const html = home('A1');
    expect(html).toContain('class="stream-billboard"');
    expect(html).toContain('เรียนต่อ');
    expect(html).toContain('รายละเอียด');
    expect(html).toContain('stream-shelf is-row is-landscape');
    expect(html).not.toContain('stream-ranked');
  });

  it('shows continue, all-courses and new-lesson rows, with progress on continue tiles', () => {
    const html = home('A1');
    for (const title of ['เรียนต่อ', 'คอร์สทั้งหมด', 'บทเรียนใหม่']) expect(html).toContain(title);
    expect(html).toContain('stream-tile-bar');
    expect(html).toContain(`href="/learn/${demoCourse.slug}?lesson=`);
  });

  it('A2 uses a split hero and 2:3 poster rows', () => {
    const html = home('A2');
    expect(html).toContain('class="stream-split"');
    expect(html).toContain('stream-shelf is-row is-poster');
    expect(html).toContain('course-image-poster');
  });

  it('A3 has no hero and a ranked row with large numerals', () => {
    const html = home('A3');
    expect(html).not.toContain('stream-billboard');
    expect(html).toContain('stream-ranked');
    expect(html).toContain('<span class="stream-rank" aria-hidden="true">1</span>');
    // The order is the shop's own, so the row must not claim to be a popularity ranking.
    expect(html).toContain('คอร์สแนะนำ');
    expect(html).not.toMatch(/ยอดนิยม|อันดับ/);
  });

  it('A3 with one course opens with that course instead of a ranking of one', () => {
    const html = home('A3', {
      ...demoCatalog,
      active: demoCatalog.active.slice(0, 1),
      locked: [],
    });
    expect(html).toContain('class="stream-split"');
    expect(html).not.toContain('stream-ranked');
    // What it teaches and who teaches it, instead of a row holding the same single course.
    expect(html).toContain('class="stream-only-course"');
    expect(html).toContain('shop-instructor');
    expect(html).not.toContain('คอร์สทั้งหมด');
  });

  it('A4 has a carousel with arrows, thumbnail tabs and a pause button, then a 4-column grid', () => {
    const html = home('A4');
    expect(html).toContain('aria-roledescription="carousel"');
    expect(html.match(/class="stream-thumb"/g)).toHaveLength(
      demoCatalog.active.length + demoCatalog.locked.length,
    );
    expect(html).toContain('aria-label="คอร์สถัดไป"');
    expect(html).toContain('หยุดสไลด์');
    expect(html).toContain('stream-shelf is-grid');
    expect(html).toContain('kit-ring');
  });

  it('picks the newest lessons from each owned course in turn', () => {
    const items = lessonItems(demoCatalog, trees);
    const newest = newestLessons(items, 2);
    expect(newest).toHaveLength(2);
    expect(newest[0]!.lesson.id).toBe(items.at(-1)!.lesson.id);
  });

  it('course page lists numbered episodes with minutes and starts the clicked one', () => {
    const html = renderToStaticMarkup(
      createElement(StreamingCoursePage, {
        course: demoCourse,
        progress,
        structure: themes.A1.structure,
        onBack: noop,
        onStart: noop,
      }),
    );
    expect(html).toContain('ตอนทั้งหมด');
    expect(html).toContain('stream-episode-number');
    expect(html).toContain('นาที');
    expect(html).toContain('เรียนต่อ');
    for (const lesson of demoCourse.modules[0]!.lessons) expect(html).toContain(lesson.title);
  });

  it('classroom is a theater: stage first, then the lesson and an up-next card', () => {
    const html = renderToStaticMarkup(
      createElement(StreamingClassroom, {
        course: demoCourse,
        initialLessonId: demoContinueLessonId,
        structure: themes.A1.structure,
        onBack: noop,
        onOpenStudio: null,
      }),
    );
    expect(html.indexOf('kit-stage')).toBeLessThan(html.indexOf('stream-theater-body'));
    expect(html).toContain('ตอนถัดไป');
    expect(html).toContain('ตอนที่ 2 / ');
  });
});
