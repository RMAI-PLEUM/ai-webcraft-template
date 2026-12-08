import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LearningShell } from './LearningShell';
import { demoCourse } from './demo-course';

afterEach(() => vi.unstubAllGlobals());

describe('lesson content', () => {
  it('renders the lesson body and disables completion in admin preview', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const html = renderToStaticMarkup(
      createElement(LearningShell, {
        course: demoCourse,
        initialLessonId: 'demo-lesson-3',
        onBack: vi.fn(),
        onOpenStudio: null,
        previewMode: true,
      }),
    );

    expect(html).toContain('class="lesson-content"');
    expect(html).toContain('Teach one transformation');
    expect(html).toContain('Read the lesson design note');
    expect(html).toContain('ตัวอย่างสำหรับผู้ดูแล');
    expect(html).toMatch(/class="next-completion-button"[^>]*disabled=""/);
  });
});
