import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LearningShell } from './LearningShell';
import { demoCourse } from './demo-course';
import { pauseForNavigation } from './ProtectedVideo';

afterEach(() => vi.unstubAllGlobals());

describe('mobile course index and lesson navigation', () => {
  const lessons = demoCourse.modules.flatMap((module) => module.lessons);
  function render(initialLessonId?: string) {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    return renderToStaticMarkup(
      createElement(LearningShell, {
        course: demoCourse,
        onBack: vi.fn(),
        onOpenStudio: null,
        ...(initialLessonId ? { initialLessonId } : {}),
      }),
    );
  }
  it('renders fresh mobile entry as collapsed full-page contents without a return-to-unopened-lesson shortcut', () => {
    const html = render();
    expect(html).toContain('learning-app is-course-menu');
    expect(html).toContain('aria-label="กลับหน้าคอร์ส"');
    expect(html).not.toContain('aria-modal=');
    expect(html).not.toContain('aria-expanded="true"');
    expect(html).not.toContain('กลับบทเรียน');
  });
  it('preserves a deep-link or resume destination instead of forcing its user through the index', () => {
    const html = render(lessons[1]!.id);
    expect(html).not.toContain('learning-app is-course-menu');
    expect(html).toContain('aria-label="กลับสารบัญคอร์ส"');
    expect(html).toContain('aria-hidden="true" inert=""');
    expect(html).toContain(lessons[1]!.title);
  });
  it('has visible Menu and Next labels plus decorative arrows, ahead of written content', () => {
    const html = render(lessons[0]!.id);
    const start = html.indexOf('class="mobile-lesson-navigation"');
    const end = html.indexOf('</nav>', start);
    const controls = html.slice(start, end);
    expect(controls).toContain('Menu');
    expect(controls).toContain('Next');
    expect(controls.match(/aria-hidden="true"/g)).toHaveLength(2);
    expect(start).toBeLessThan(html.indexOf('class="lesson-content"'));
    expect(controls).not.toContain('disabled=');
  });
  it('disables Next at the last lesson, without fabricating another destination', () => {
    const html = render(lessons.at(-1)!.id);
    const start = html.indexOf('class="mobile-lesson-navigation"');
    const controls = html.slice(start, html.indexOf('</nav>', start));
    expect(controls).toContain('<button disabled="">Next');
  });
});

describe('video handoff to course Menu', () => {
  it('pauses without seeking, marking complete or playing automatically', () => {
    const video = { pause: vi.fn(), play: vi.fn(), currentTime: 83 };
    const pendingRestore = { resume: true, time: 83 };
    pauseForNavigation(video, pendingRestore);
    expect(video.pause).toHaveBeenCalledOnce();
    expect(video.play).not.toHaveBeenCalled();
    expect(video.currentTime).toBe(83);
    expect(pendingRestore).toEqual({ resume: false, time: 83 });
  });
  it('cancels a pending auto-resume even if metadata has not produced a video element yet', () => {
    const pendingRestore = { resume: true };
    pauseForNavigation(null, pendingRestore);
    expect(pendingRestore.resume).toBe(false);
    expect(() => pauseForNavigation(null, null)).not.toThrow();
  });
});
