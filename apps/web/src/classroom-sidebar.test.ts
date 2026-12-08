import { readFileSync } from 'node:fs';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { demoContinueLessonId, demoCourse } from './demo-course';
import { LearningShell } from './LearningShell';

afterEach(() => vi.unstubAllGlobals());

function sidebar() {
  vi.stubGlobal('window', { location: { search: '' }, matchMedia: () => ({ matches: false }) });
  return renderToStaticMarkup(
    createElement(LearningShell, {
      course: demoCourse,
      initialLessonId: demoContinueLessonId,
      onBack: () => undefined,
      onOpenStudio: null,
      family: 'C',
    }),
  );
}

describe('classroom sidebar module headers', () => {
  it('renders each หมวด as one toggle row with a small outline chevron', () => {
    const html = sidebar();
    const toggles = html.match(/<button class="module-toggle"[^>]*>/g) ?? [];
    expect(toggles).toHaveLength(demoCourse.modules.length);
    const chevrons = html.match(/<svg class="module-chevron"[^>]*>/g) ?? [];
    expect(chevrons).toHaveLength(demoCourse.modules.length);
    for (const chevron of chevrons) {
      expect(chevron).toContain('width="18"');
      expect(chevron).toContain('height="18"');
      expect(chevron).toContain('fill="none"');
      expect(chevron).toContain('stroke="currentColor"');
    }
  });

  it('opens only the module that holds the current lesson', () => {
    const html = sidebar();
    const current = demoCourse.modules.find((module) =>
      module.lessons.some((lesson) => lesson.id === demoContinueLessonId),
    )!;
    for (const module of demoCourse.modules) {
      const open = module.id === current.id;
      expect(html).toContain(`aria-expanded="${open}" aria-controls="module-lessons-${module.id}"`);
    }
  });

  it('sizes the chevron in the base classroom CSS so it can never fill the row', () => {
    const css = readFileSync(new URL('./classroom.css', import.meta.url), 'utf8');
    const rule = /\.module-chevron\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/width:\s*18px/);
    expect(rule).toMatch(/height:\s*18px/);
    expect(rule).toMatch(/fill:\s*none/);
    expect(rule).toMatch(/flex:\s*none/);
  });
});
