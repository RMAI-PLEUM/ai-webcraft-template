import type { LearningCourseResponse } from '@lms/contracts';
import { themes, type ThemeCode } from '@lms/shop';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { demoCatalog, demoContinueLessonId, demoCourse } from '../demo-course';
import { familyKit } from './index';
import { InstructorClassroom, InstructorCoursePage, InstructorHome } from './instructor';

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
    createElement(InstructorHome, {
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

describe('B: ตัวตนเป็นจุดเด่น family', () => {
  it('is the kit for every B template', () => {
    expect(familyKit('B').Home).toBe(InstructorHome);
    expect(familyKit('B').Classroom).toBe(InstructorClassroom);
  });

  it('every home has the instructor, a trailer button and what you will learn', () => {
    for (const code of ['B1', 'B2', 'B3', 'B4'] as const) {
      const html = home(code);
      expect(html, code).toContain('ดูตัวอย่างคลาส');
      expect(html, code).toContain('master-outcomes');
      expect(html, code).toContain('ต้น ทำเป็น');
    }
  });

  it('B1 is a split hero with the portrait, then numbered course rows', () => {
    const html = home('B1');
    expect(html).toContain('master-hero-portrait');
    expect(html).toContain('master-rows');
  });

  it('B2 is a gallery of tall portrait cards with a name overlay', () => {
    const html = home('B2');
    expect(html).toContain('master-portraits');
    expect(html).toContain('course-image-poster');
    expect(html).toContain('master-portrait-name');
    expect(html).not.toContain('master-rows');
  });

  it('B3 leads with a chapter-card grid labelled บทที่ 01', () => {
    const html = home('B3');
    expect(html.indexOf('master-chapter-grid')).toBeLessThan(html.indexOf('master-split'));
    expect(html).toContain('บทที่ 01');
    expect(html).toContain(`href="/learn/${demoCourse.slug}?lesson=`);
  });

  it('B4 is a magazine with a pull-quote and alternating feature blocks', () => {
    const html = home('B4');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('master-feature is-flipped');
  });

  it('course page has numbered chapter cards, the instructor bio and who it is for', () => {
    const html = renderToStaticMarkup(
      createElement(InstructorCoursePage, {
        course: demoCourse,
        progress,
        structure: themes.B1.structure,
        onBack: noop,
        onStart: noop,
      }),
    );
    expect(html).toContain('บทที่ 01');
    expect(html).toContain('เกี่ยวกับเรา');
    expect(html).toContain('นาที');
  });

  it('classroom has a video stage, a playlist rail and three working tabs', () => {
    const html = renderToStaticMarkup(
      createElement(InstructorClassroom, {
        course: demoCourse,
        initialLessonId: demoContinueLessonId,
        structure: themes.B1.structure,
        onBack: noop,
        onOpenStudio: null,
      }),
    );
    expect(html).toContain('kit-stage');
    expect(html).toContain('master-playlist');
    for (const tab of ['ภาพรวม', 'แบบฝึกหัด', 'ไฟล์ประกอบ']) expect(html).toContain(tab);
    expect(html).toContain('aria-selected="true"');
  });
});
