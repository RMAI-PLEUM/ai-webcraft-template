import type { LearningCourseResponse } from '@lms/contracts';
import { themes, type ThemeCode } from '@lms/shop';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { demoCatalog, demoContinueLessonId, demoCourse } from '../demo-course';
import { HandbookClassroom, HandbookCoursePage, HandbookHome, stepsOf, weekOf } from './handbook';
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
const lessons = demoCourse.modules.flatMap((module) => module.lessons);

function home(code: ThemeCode) {
  return renderToStaticMarkup(
    createElement(HandbookHome, {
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
    createElement(HandbookCoursePage, {
      course: demoCourse,
      progress,
      structure: themes[code].structure,
      onBack: noop,
      onStart: noop,
    }),
  );
}

describe('E: คู่มือ family', () => {
  it('is the kit for every E template', () => {
    for (const code of ['E1', 'E2', 'E3', 'E4'] as const) {
      expect(familyKit(themes[code].family.id).Home).toBe(HandbookHome);
    }
    expect(familyKit('E').Classroom).toBe(HandbookClassroom);
  });

  it('E1 puts courses as books on a shelf', () => {
    const html = home('E1');
    expect(html).toContain('ชั้นหนังสือ');
    expect(html).toContain('class="hb-shelf"');
    expect(html).toContain('hb-book-cover');
    expect(html).toContain('course-image-poster');
  });

  it('E1 course page is a contents page with dotted leaders and page numbers', () => {
    const html = coursePage('E1');
    expect(html).toContain('สารบัญ');
    expect(html).toContain('hb-leader-dots');
    expect(html).toContain('<span class="hb-leader-page">1</span>');
    expect(html).toContain('ภาคที่ 1');
    for (const lesson of lessons) expect(html).toContain(lesson.title);
  });

  it('E2 is a checklist of numbered steps with a sticky meter', () => {
    const html = home('E2');
    expect(html).toContain('class="hb-sticky"');
    expect(html).toMatch(/ทำแล้ว <strong>\d+<\/strong> \/ \d+ ขั้นตอน/);
    expect(html).toContain('ขั้นตอนที่ 1');
    expect(html).toContain('hb-tick');
    expect(coursePage('E2')).toContain('ขั้นตอนที่ 1');
  });

  it('E3 is a syllabus: course table, weekly plan, outcomes and assessment', () => {
    const html = home('E3');
    expect(html).toContain('ประมวลรายวิชา');
    expect(html).toContain('class="hb-table"');
    expect(html).toContain('สัปดาห์ที่ 1');
    const page = coursePage('E3');
    expect(page).toContain('ผลการเรียนรู้');
    expect(page).toContain('แผนการเรียนรายสัปดาห์');
    expect(page).toContain('การวัดผล');
    expect(page).toContain('ข้อมูลตัวอย่าง');
  });

  it('E4 shows recipe cards with time, level, tools and numbered steps', () => {
    const html = home('E4');
    expect(html).toContain('การ์ดสูตร');
    expect(html).toContain('ใช้เวลา');
    expect(html).toContain('⏱︎');
    const page = coursePage('E4');
    expect(page).toContain('การ์ดที่ 1');
    expect(page).toContain('ขั้นตอน');
    expect(page).toContain('class="hb-method"');
  });

  it('spreads lessons over at most four weeks and reads steps from lesson lists', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((index) => weekOf(index, 8))).toEqual([
      1, 1, 2, 2, 3, 3, 4, 4,
    ]);
    expect([0, 1].map((index) => weekOf(index, 2))).toEqual([1, 2]);
    const withList = lessons.find((lesson) => lesson.content.some((b) => b.type === 'list'));
    if (withList) expect(stepsOf(withList).length).toBeGreaterThan(0);
  });

  it('classroom counts lessons in this course, with the contents page and lesson links', () => {
    const html = renderToStaticMarkup(
      createElement(HandbookClassroom, {
        course: demoCourse,
        initialLessonId: demoContinueLessonId,
        structure: themes.E1.structure,
        onBack: noop,
        onOpenStudio: null,
      }),
    );
    expect(html).toContain('data-family="E"');
    const total = lessons.length;
    const index = lessons.findIndex((lesson) => lesson.id === demoContinueLessonId) + 1;
    const text = html.replace(/<!-- -->/g, '');
    expect(text).toContain(`บทที่ ${index} / ${total}`);
    expect(text).toMatch(/ · หน้า \d+ ในสารบัญ/);
    expect(text).toContain(`${index} / ${total}</span>`);
    expect(html).toContain('← บทก่อน');
    expect(html).toContain('บทถัดไป →');
  });
});
