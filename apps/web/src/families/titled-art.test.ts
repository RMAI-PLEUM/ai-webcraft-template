import type { LearningCourseCatalogResponse, LearningCourseResponse } from '@lms/contracts';
import { shop, themes, type ThemeCode } from '@lms/shop';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { demoCatalog, demoCourse } from '../demo-course';
import { GalleryCoursePage } from './gallery';
import { HandbookCoursePage } from './handbook';
import { familyKit } from './index';
import { StreamingCoursePage } from './streaming';
import type { CoursePageProps, HomeProps } from './kit';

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

const noop = () => undefined;
const lessons = demoCourse.modules.flatMap((module) => module.lessons);

/** A course in shop.config.json with both designed posters, if the shop still has one. */
const designedSlug = Object.entries(shop.courses).find(
  ([, extras]) => extras.poster && extras.cover,
)?.[0];

function catalogFor(slug: string) {
  const [first, ...rest] = demoCatalog.active;
  const catalog: LearningCourseCatalogResponse = {
    ...demoCatalog,
    active: [{ ...first!, slug }, ...rest],
  };
  const course = { ...demoCourse, slug };
  const trees: Record<string, LearningCourseResponse> = {
    [slug]: { access: first!.access, course, progress: first!.progress! },
  };
  return { catalog, trees, course, progress: first!.progress! };
}

function home(code: ThemeCode, slug = demoCourse.slug) {
  const { catalog, trees } = catalogFor(slug);
  const Home = familyKit(themes[code].family.id).Home as ComponentType<HomeProps>;
  return renderToStaticMarkup(
    createElement(Home, {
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

function coursePage(Page: ComponentType<CoursePageProps>, code: ThemeCode, slug: string) {
  const { course, progress } = catalogFor(slug);
  return renderToStaticMarkup(
    createElement(Page, {
      course,
      progress,
      structure: themes[code].structure,
      onBack: noop,
      onStart: noop,
    }),
  );
}

const hiddenTitle = `<h1 class="sr-only">${demoCourse.title}</h1>`;

describe('designed titles are never shown twice', () => {
  it('uploaded art keeps the visible hero title', () => {
    expect(home('A1')).toContain(`<h1 class="stream-hero-title">${demoCourse.title}</h1>`);
  });

  it.runIf(designedSlug)('A heroes keep the title for screen readers only', () => {
    for (const code of ['A1', 'A2', 'A4'] as const) {
      const html = home(code, designedSlug);
      expect(html).toContain(hiddenTitle);
      expect(html).not.toContain('class="stream-hero-title"');
      expect(html).toContain('data-titled="true"');
    }
    expect(coursePage(StreamingCoursePage, 'A1', designedSlug!)).toContain(hiddenTitle);
  });

  it.runIf(designedSlug)('B4 features, D course pages and E1 contents pages hide it too', () => {
    expect(home('B4', designedSlug)).toContain(`<h2 class="sr-only">${demoCourse.title}</h2>`);
    expect(coursePage(GalleryCoursePage, 'D1', designedSlug!)).toContain(hiddenTitle);
    expect(coursePage(HandbookCoursePage, 'E1', designedSlug!)).toContain(hiddenTitle);
  });
});

describe('lessons never repeat one picture', () => {
  it('B3 chapters and D2 lesson tiles are numbered tiles, not the course art', () => {
    const chapters = home('B3');
    const cards = chapters.match(/class="master-chapter"/g)?.length ?? 0;
    expect(cards).toBeGreaterThan(1);
    expect(chapters.match(/kit-lesson-tile/g)).toHaveLength(cards);
    expect(chapters).toContain('<b>01</b>');
    expect(chapters).toContain('<b>02</b>');
    expect(home('D2')).toContain('gal-shot is-number');
  });

  it('A episode lists use numbered tiles', () => {
    const page = coursePage(StreamingCoursePage, 'A1', demoCourse.slug);
    const firstSeason = demoCourse.modules[0]!.lessons.length;
    expect(page.match(/kit-lesson-tile/g)).toHaveLength(firstSeason);
    expect(lessons.length).toBeGreaterThanOrEqual(firstSeason);
  });
});
