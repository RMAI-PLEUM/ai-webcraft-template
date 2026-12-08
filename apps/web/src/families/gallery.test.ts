import type { LearningCourseResponse } from '@lms/contracts';
import { shop, themes, type ThemeCode } from '@lms/shop';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { demoCatalog, demoContinueLessonId, demoCourse } from '../demo-course';
import { GalleryClassroom, GalleryCoursePage, GalleryHome, lessonFrame } from './gallery';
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
    createElement(GalleryHome, {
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

describe('D: แกลเลอรี family', () => {
  it('is the kit for every D template', () => {
    for (const code of ['D1', 'D2', 'D3', 'D4'] as const) {
      expect(familyKit(themes[code].family.id).Home).toBe(GalleryHome);
    }
    expect(familyKit('D').Classroom).toBe(GalleryClassroom);
  });

  it('every home has category chips and a search box above the pictures', () => {
    for (const code of ['D1', 'D2', 'D3', 'D4'] as const) {
      const html = home(code);
      expect(html).toContain('aria-label="กรองตามหมวด"');
      expect(html).toMatch(/aria-pressed="true"[^>]*>ทั้งหมด</);
      expect(html).toContain('type="search"');
    }
  });

  it('D1 is masonry with course posters and lesson tiles of mixed shapes', () => {
    const html = home('D1');
    expect(html).toContain('gal-grid is-masonry');
    expect(html).toContain('course-image-poster');
    expect(html).toContain('--gal-ratio:16 / 9');
    expect(html).toContain('--gal-ratio:4 / 5');
    expect(html).toContain(`href="/learn/${demoCourse.slug}?lesson=`);
  });

  it('D2 is square tiles that reveal the title and a progress ring', () => {
    const html = home('D2');
    expect(html).toContain('gal-grid is-tiles');
    expect(html).toContain('kit-ring');
    expect(html).toContain('--gal-ratio:1 / 1');
  });

  it('D3 is a lookbook of slides with arrows and keyboard help', () => {
    const html = home('D3');
    expect(html).toContain('aria-roledescription="carousel"');
    expect(html).toContain('aria-roledescription="slide"');
    expect(html).toContain('aria-label="คอร์สถัดไป"');
    expect(html).toContain('ใช้ปุ่มลูกศรซ้ายและขวา');
  });

  it('D4 is a bento grid with a large tile and stat tiles', () => {
    const html = home('D4');
    expect(html).toContain('class="gal-bento"');
    expect(html).toContain('is-big');
    expect(html).toContain('เรียนแล้ว');
    expect(html).toContain('บทถัดไป');
    expect(html).toContain(`${progress.percent}%`);
  });

  it('crops a designed poster below its title for lesson pictures', () => {
    const designed = Object.entries(shop.courses).find(([, extras]) => extras.poster);
    if (!designed) return;
    const course = { slug: designed[0], thumbnailMediaId: null, title: 'x' };
    for (const ratio of ['16 / 9', '1 / 1', '4 / 5', '3 / 2']) {
      const frame = lessonFrame(course, 3, ratio);
      expect(frame.shape).toBe('poster');
      const style = frame.style as Record<string, string | number>;
      const y = Number(String(style['--gal-pos']).split(' ')[1]!.replace('%', '')) / 100;
      const zoom = Number(style['--gal-zoom']);
      const [w, h] = ratio.split('/').map(Number);
      const visible = Math.min(1, h! / w! / 1.5) / zoom;
      // Top edge of what shows, as a share of the poster's height.
      expect(y * (1 - visible)).toBeGreaterThanOrEqual(0.27);
    }
  });

  it('course page has a big cover and a picture for every lesson', () => {
    const html = renderToStaticMarkup(
      createElement(GalleryCoursePage, {
        course: demoCourse,
        progress,
        structure: themes.D1.structure,
        onBack: noop,
        onStart: noop,
      }),
    );
    expect(html).toContain('gal-cover-art');
    const lessons = demoCourse.modules.flatMap((module) => module.lessons);
    expect(html.match(/class="gal-lesson"/g)).toHaveLength(lessons.length);
    expect(html).toContain('เรียนต่อ');
  });

  it('classroom is a viewer with arrows, a filmstrip and a notes panel', () => {
    const html = renderToStaticMarkup(
      createElement(GalleryClassroom, {
        course: demoCourse,
        initialLessonId: demoContinueLessonId,
        structure: themes.D1.structure,
        onBack: noop,
        onOpenStudio: null,
      }),
    );
    expect(html).toContain('gal-arrow is-prev');
    expect(html).toContain('gal-arrow is-next');
    expect(html).toContain('aria-label="บทเรียนทั้งหมด"');
    expect(html).toContain('aria-current="true"');
    expect(html).toContain('aria-label="โน้ตบทเรียน"');
    expect(html).toContain('id="lesson-content"');
  });
});
