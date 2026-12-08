import { describe, expect, it } from 'vitest';

import {
  clampLessonSidebarWidth,
  lessonSidebarMaxWidth,
  LESSON_SIDEBAR_DEFAULT_WIDTH,
} from './lesson-sidebar-resize';

describe('LMS Next lesson sidebar resize', () => {
  it('starts at the measured reference width and caps at half the viewport', () => {
    expect(LESSON_SIDEBAR_DEFAULT_WIDTH).toBe(380);
    expect(lessonSidebarMaxWidth(1470)).toBe(735);
    expect(lessonSidebarMaxWidth(1024)).toBe(512);
  });

  it('keeps a usable lesson area while dragging or using the keyboard', () => {
    expect(clampLessonSidebarWidth(200, 1470)).toBe(280);
    expect(clampLessonSidebarWidth(498.3, 1470)).toBe(498);
    expect(clampLessonSidebarWidth(900, 1470)).toBe(735);
    expect(clampLessonSidebarWidth(600, 900)).toBe(450);
  });
});
