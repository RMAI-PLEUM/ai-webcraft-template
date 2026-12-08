import type { CourseTree, LessonContentBlock } from '@lms/contracts';
import { themes, type ThemeCode } from '@lms/shop';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { lessonPosterUrl } from '../course-art';
import { ProtectedVideo } from '../ProtectedVideo';
import { demoCourse } from '../demo-course';
import { lessonTodos } from './docs';
import { viewerLayout } from './gallery';
import { familyKit } from './index';
import { classLayout, trailerFromOutline } from './instructor';
import { LessonTile, lessonPictureUrl } from './kit';
import { theaterLayout } from './streaming';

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

const IMAGE = '11111111-2222-5333-8444-555555555555';
const steps = ['ตั้งโต๊ะชิดหน้าต่าง', 'ติดกระดาษเป็นฉากโค้ง', 'วางโฟมบอร์ดลบเงา'];
const content: LessonContentBlock[] = [
  { type: 'heading', level: 2, text: 'มุมถ่ายเล็ก ๆ ในบ้าน' },
  { type: 'paragraph', text: 'โต๊ะเล็กหนึ่งตัวกับกระดาษหนึ่งแผ่นก็พอ' },
  { type: 'image', alt: 'มุมถ่ายภาพ', mediaId: IMAGE },
  { type: 'heading', level: 3, text: 'ลงมือทำ' },
  { type: 'list', style: 'ordered', items: steps },
  { type: 'link', text: 'ไปที่ชุมชน', url: 'http://localhost:5173/community' },
];

/** The demo course with a lesson picture, ordered steps and a clip length on every lesson. */
const course: CourseTree = {
  ...demoCourse,
  modules: demoCourse.modules.map((module) => ({
    ...module,
    lessons: module.lessons.map((lesson) => ({ ...lesson, content, videoDurationSeconds: 24 })),
  })),
};
const first = course.modules[0]!.lessons[0]!;

function classroom(code: ThemeCode) {
  const Classroom = familyKit(themes[code].family.id).Classroom;
  return renderToStaticMarkup(
    createElement(Classroom, {
      course,
      initialLessonId: first.id,
      structure: themes[code].structure,
      onBack: () => undefined,
      onOpenStudio: null,
    }),
  );
}

describe('each template in a family has its own classroom', () => {
  it('A: list, poster column, left rail and a carousel under the player', () => {
    expect(
      (['A1', 'A2', 'A3', 'A4'] as const).map((c) => theaterLayout(themes[c].structure)),
    ).toEqual(['list', 'posters', 'rail', 'carousel']);
    expect(classroom('A1')).toContain('class="stream-mini-list"');
    const a2 = classroom('A2');
    expect(a2).toContain('class="stream-poster-column"');
    expect(a2).toContain('kit-lesson-tile is-portrait is-photo');
    expect(classroom('A3')).toContain('class="stream-episode-rail"');
    const a4 = classroom('A4');
    expect(a4).toContain('class="stream-ep-carousel"');
    expect(a4.indexOf('stream-ep-carousel')).toBeLessThan(a4.indexOf('stream-theater-body'));
  });

  it('B: side playlist, playlist under the video, editorial two-column article', () => {
    expect(
      (['B1', 'B2', 'B3', 'B4'] as const).map((c) => classLayout(themes[c].structure)),
    ).toEqual(['playlist', 'below', 'playlist', 'editorial']);
    const b2 = classroom('B2');
    expect(b2).toContain('master-playlist is-below');
    expect(b2.indexOf('master-playlist is-below')).toBeLessThan(b2.indexOf('master-class-head'));
    const b4 = classroom('B4');
    expect(b4).toContain('class="master-editorial-columns"');
    expect(b4).not.toContain('role="tablist"');
    expect(b4).toContain('แบบฝึกหัด');
    expect(classroom('B1')).toContain('master-playlist-thumb');
  });

  it('B trailer plays the first free lesson with a clip from the public outline', () => {
    const lesson = (id: string, freePreview: boolean, hasVideo: boolean) => ({
      id,
      title: id,
      freePreview,
      hasVideo,
    });
    expect(
      trailerFromOutline({
        outline: {
          modules: [
            { lessons: [lesson('l1', true, false), lesson('l2', false, true)] },
            { lessons: [lesson('l3', true, true)] },
          ],
        },
      }),
    ).toEqual({ id: 'l3', title: 'l3' });
    expect(trailerFromOutline({ outline: { modules: [] } })).toBeNull();
    expect(trailerFromOutline(null)).toBeNull();
  });

  it('B files tab never offers made-up files', () => {
    expect(classroom('B4')).not.toContain('ยังไม่มีไฟล์ประกอบจริง');
    expect(classroom('B4')).toContain('คลาสนี้ยังไม่มีไฟล์ประกอบ');
  });

  it('C3 turns the lesson steps into a small board, C4 has no sidebar and a page index', () => {
    const c3 = classroom('C3');
    expect(c3).toContain('class="doc-todo-board"');
    for (const column of ['ต้องทำ', 'กำลังทำ', 'เสร็จแล้ว']) expect(c3).toContain(column);
    for (const step of steps) expect(c3).toContain(step);
    expect(classroom('C1')).not.toContain('doc-todo-board');
    const c4 = classroom('C4');
    expect(c4).toContain('aria-label="ในหน้านี้"');
    expect(c4).not.toContain('course-contents');
    expect(lessonTodos({ content: [] }).own).toBe(false);
  });

  it('D: filmstrip, lesson tile grid, full-bleed slide, bento', () => {
    expect(
      (['D1', 'D2', 'D3', 'D4'] as const).map((c) => viewerLayout(themes[c].structure)),
    ).toEqual(['film', 'tiles', 'slide', 'bento']);
    expect(classroom('D1')).toContain('class="gal-filmstrip"');
    const d2 = classroom('D2');
    expect(d2).toContain('class="gal-lesson-tiles"');
    expect(d2).not.toContain('gal-filmstrip');
    const d3 = classroom('D3');
    expect(d3).toContain('class="gal-slide-view"');
    // The title and the dots sit in a bar under the clip, not over the picture or its controls.
    const frame = d3.slice(d3.indexOf('gal-slide-frame'), d3.indexOf('gal-slide-bar'));
    expect(frame).not.toContain('gal-slide-caption');
    expect(frame).not.toContain('gal-slide-dots');
    expect(d3.indexOf('gal-slide-bar')).toBeLessThan(d3.indexOf('gal-slide-caption'));
    const d4 = classroom('D4');
    // Not the course-grid bento: that one has fixed-height rows.
    expect(d4).toContain('class="gal-bento-room"');
    for (const tile of ['is-clip', 'is-notes', 'is-next'])
      expect(d4).toContain(`gal-bento-tile ${tile}`);
    expect(d4).not.toContain('gal-notes-toggle');
  });

  it('E2 ticks steps, E3 heads the lesson with its week and outcome, E4 is a recipe card', () => {
    const e2 = classroom('E2');
    expect(e2).toContain('class="hb-check-steps"');
    expect(e2.match(/type="checkbox"/g)?.length).toBeGreaterThanOrEqual(steps.length);
    const e3 = classroom('E3');
    expect(e3).toContain('class="hb-week-head"');
    expect(e3).toContain('ผลการเรียนรู้ของบทนี้');
    expect(e3).toContain('มุมถ่ายเล็ก ๆ ในบ้าน');
    const e4 = classroom('E4');
    expect(e4).toContain('class="hb-recipe-card"');
    for (const fact of ['ใช้เวลา', 'ระดับ', 'อุปกรณ์', '24 วินาที']) expect(e4).toContain(fact);
    expect(e4).toContain('class="hb-recipe-steps"');
    expect(classroom('E1')).not.toContain('hb-recipe-card');
  });
});

describe('lesson pictures', () => {
  it("come from the lesson's first image block through the lesson image route", () => {
    expect(lessonPictureUrl('phone-photo', first)).toBe(
      `/api/learning/courses/phone-photo/lessons/${first.id}/images/${IMAGE}`,
    );
    expect(lessonPictureUrl('phone-photo', first, true)).toBe(
      `/api/admin/media/${IMAGE}/image-preview`,
    );
    expect(lessonPictureUrl('phone-photo', { id: 'x', content: [] })).toBeNull();
  });

  it('show with a number badge, and fall back to the number tile without a picture', () => {
    const photo = renderToStaticMarkup(
      createElement(LessonTile, { course: demoCourse, number: 3, lesson: first }),
    );
    expect(photo).toContain('kit-lesson-photo');
    expect(photo).toContain('<b>03</b>');
    const tile = renderToStaticMarkup(
      createElement(LessonTile, {
        course: demoCourse,
        number: 3,
        lesson: { id: 'x', content: [] },
      }),
    );
    expect(tile).toContain('kit-lesson-mark');
    expect(tile).not.toContain('kit-lesson-photo');
  });
});

describe('video posters', () => {
  const ref = { slug: 'phone-photo', thumbnailMediaId: null };
  const art = { courses: { 'phone-photo': { cover: '/sample/cover.webp' } } };

  it("use the lesson's own picture through the route the viewer can read", () => {
    expect(lessonPosterUrl(ref, first, {}, art)).toBe(
      `/api/learning/courses/phone-photo/lessons/${first.id}/images/${IMAGE}`,
    );
    expect(lessonPosterUrl(ref, first, { freePreview: true }, art)).toBe(
      `/api/learning/courses/phone-photo/preview/${first.id}/images/${IMAGE}`,
    );
    expect(lessonPosterUrl(ref, first, { previewMode: true }, art)).toBe(
      `/api/admin/media/${IMAGE}/image-preview`,
    );
  });

  it('fall back to the course landscape art, and to nothing without art', () => {
    expect(lessonPosterUrl(ref, { id: 'x', content: [] }, {}, art)).toBe('/sample/cover.webp');
    expect(lessonPosterUrl(ref, null, {}, art)).toBe('/sample/cover.webp');
    expect(lessonPosterUrl(ref, null, {}, { courses: {} })).toBeNull();
  });

  it('show in the player while it is still getting its playback link', () => {
    const html = renderToStaticMarkup(
      createElement(ProtectedVideo, {
        courseSlug: 'phone-photo',
        lessonId: first.id,
        title: first.title,
        poster: '/sample/cover.webp',
      }),
    );
    expect(html).toContain('class="video-poster" src="/sample/cover.webp"');
  });
});
