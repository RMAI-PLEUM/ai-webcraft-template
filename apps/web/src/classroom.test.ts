import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StudentDashboard } from './StudentDashboard';
import { LearningShell } from './LearningShell';
import { demoCatalog, demoCourse } from './demo-course';
import { playbackGrantPath } from './ProtectedVideo';
import { LearnerHeader } from './LearnerHeader';
import { App, LearningApplication } from './App';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Phase 8 learner presentation', () => {
  it('renders the site navigation with every main destination', () => {
    const html = renderToStaticMarkup(createElement(LearnerHeader));
    for (const href of ['/', '/courses', '/my-courses', '/saved', '/search'])
      expect(html).toContain(`href="${href}"`);
    // The shop sends no in-app notifications, so nothing may promise any.
    expect(html).not.toContain('การแจ้งเตือน');
    expect(html).not.toContain('/certificates');
    expect(html).not.toContain('/articles');
  });
  it('honors an explicit inert presentation on the header', () => {
    const html = renderToStaticMarkup(createElement(LearnerHeader, { inert: true }));
    expect(html).toMatch(/<header class="site-header[^"]*"[^>]*inert=""/);
  });
  it('opens the course catalog at the home route for signed-in learners', () => {
    vi.stubGlobal('window', {
      location: { href: 'https://learn.example.test/', pathname: '/', search: '' },
    });
    const home = renderToStaticMarkup(createElement(LearningApplication));
    expect(home).toContain('class="site-frame template-home');
  });
  it('checks the session before exposing the classroom at a signed-out entry', () => {
    vi.stubGlobal('window', {
      location: { href: 'https://learn.example.test/', pathname: '/', search: '' },
    });
    const html = renderToStaticMarkup(createElement(App));
    expect(html).toContain('กำลังเตรียมห้องเรียน');
    expect(html).not.toContain('<h1>คอร์สเรียน</h1>');
  });
  it('has shallow navigation and readable progress without developer access claims', () => {
    vi.stubEnv('DEV', true);
    const html = renderToStaticMarkup(
      createElement(StudentDashboard, {
        onOpenCourse: vi.fn(),
        onOpenStudio: null,
        previewCatalog: demoCatalog,
      }),
    );
    expect(html).toContain('href="/search"');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain(`aria-valuenow="${demoCatalog.active[0]!.progress!.percent}"`);
    for (const text of ['Lifetime', 'entitlement', 'UTC', 'Admin workspace', 'Course Studio'])
      expect(html).not.toContain(text);
  });
  it('starts production with real loading rather than a fake demo enrollment', () => {
    vi.stubEnv('DEV', false);
    const html = renderToStaticMarkup(
      createElement(StudentDashboard, { onOpenCourse: vi.fn(), onOpenStudio: null }),
    );
    expect(html).toContain('กำลังโหลดคอร์ส');
    expect(html).not.toContain(demoCourse.title);
    expect(html).not.toContain('Local preview data');
  });
  it('keeps preview explicitly labeled and disables learner completion', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const html = renderToStaticMarkup(
      createElement(LearningShell, {
        course: demoCourse,
        onBack: vi.fn(),
        onOpenStudio: vi.fn(),
        previewMode: true,
      }),
    );
    expect(html).toContain('ตัวอย่างสำหรับผู้ดูแล');
    expect(html).toMatch(/class="course-layout"[^>]*><aside/);
    expect(html).toContain('ไม่บันทึกความคืบหน้าของผู้เรียน');
    expect(html).toMatch(/class="next-completion-button"[^>]*disabled=""/);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('Access verified');
  });
  it('starts fresh mobile course entry in full-page contents rather than a modal drawer', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    const html = renderToStaticMarkup(
      createElement(LearningShell, { course: demoCourse, onBack: vi.fn(), onOpenStudio: null }),
    );
    expect(html).toContain('learning-app is-course-menu');
    expect(html).toContain('aria-label="สารบัญคอร์ส" aria-hidden="false"');
    expect(html).toContain('id="lesson-content" tabindex="-1" hidden="" inert=""');
    expect(html).not.toContain('กลับบทเรียน');
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('drawer-scrim');
  });
});

describe('separate existing playback authorization routes', () => {
  it('never adds an admin bypass parameter to the learner route', () => {
    expect(playbackGrantPath('sample/course', 'lesson/2')).toBe(
      '/api/learning/courses/sample%2Fcourse/lessons/lesson%2F2/video-playback',
    );
    expect(playbackGrantPath('sample', 'lesson', null)).toBe(
      '/api/learning/courses/sample/lessons/lesson/video-playback',
    );
  });
  it('uses only the already permission-protected admin preview route for Owner preview', () => {
    expect(playbackGrantPath('sample', 'lesson', 'media/1')).toBe(
      '/api/admin/media/media%2F1/preview',
    );
  });
});
