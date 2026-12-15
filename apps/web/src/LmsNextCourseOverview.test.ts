import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { LmsNextCourseOverview } from './LmsNextCourseOverview';
import { demoCourse } from './demo-course';

describe('course overview curriculum', () => {
  it('shows the whole cover at its natural ratio without stretching to the summary height', () => {
    const styles = readFileSync(new URL('./lms-next.css', import.meta.url), 'utf8');
    expect(styles).toMatch(
      /\.next-overview-cover:has\(> img\)\s*\{[^}]*align-self:\s*start;[^}]*min-height:\s*0;[^}]*aspect-ratio:\s*auto;/s,
    );
    expect(styles).toMatch(
      /\.next-overview-cover img\s*\{[^}]*display:\s*block;[^}]*width:\s*100%;[^}]*height:\s*auto;[^}]*object-fit:\s*contain;/s,
    );
    expect(styles).toMatch(
      /\.next-overview-cover,\s*\.next-overview-summary\s*\{[^}]*overflow:\s*hidden;[^}]*border-radius:\s*32px;/s,
    );
  });

  it('starts with all modules collapsed and keeps their lessons inert until opened', () => {
    const html = renderToStaticMarkup(
      createElement(LmsNextCourseOverview, {
        course: demoCourse,
        progress: null,
        onBack: vi.fn(),
        onStart: vi.fn(),
      }),
    );

    expect(html.match(/class="next-module" data-expanded="false"/g)).toHaveLength(
      demoCourse.modules.length,
    );
    const curriculum = html.slice(html.indexOf('class="next-module"'));
    expect(curriculum.match(/aria-expanded="false"/g)).toHaveLength(demoCourse.modules.length);
    expect(html).toContain('aria-controls=');
    expect(html.match(/inert=""/g)).toHaveLength(demoCourse.modules.length);
    expect(html).not.toContain('<details');
  });

  it('shows a long sales poster whole under the description on the class page', () => {
    const html = renderToStaticMarkup(
      createElement(LmsNextCourseOverview, {
        course: demoCourse,
        progress: null,
        onBack: vi.fn(),
        onStart: vi.fn(),
        publicView: {
          header: null,
          coverUrl: null,
          badge: 'คอร์สออนไลน์',
          facts: [],
          price: null,
          actions: null,
          lessonTag: () => null,
          onLesson: vi.fn(),
          longPoster: '/brand/long-poster.webp',
        },
      }),
    );
    expect(html).toContain('<figure class="next-long-poster"><img src="/brand/long-poster.webp"');
    expect(html.indexOf('next-long-poster')).toBeLessThan(html.indexOf('next-curriculum'));
  });

  it('animates the panel but disables transitions for reduced motion', () => {
    const styles = readFileSync(new URL('./lms-next.css', import.meta.url), 'utf8');
    expect(styles).toMatch(/\.next-module-panel\s*\{[^}]*grid-template-rows:\s*0fr/s);
    expect(styles).toMatch(
      /\.next-module\[data-expanded='true'\] \.next-module-panel\s*\{[^}]*grid-template-rows:\s*1fr/s,
    );
    expect(styles).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.next-module-panel[\s\S]*transition:\s*none/,
    );
  });
});
