export const LESSON_SIDEBAR_MIN_WIDTH = 280;
export const LESSON_SIDEBAR_DEFAULT_WIDTH = 380;

export function lessonSidebarMaxWidth(viewportWidth: number): number {
  return Math.max(LESSON_SIDEBAR_MIN_WIDTH, Math.min(735, Math.floor(viewportWidth / 2)));
}

export function clampLessonSidebarWidth(width: number, viewportWidth: number): number {
  return Math.min(
    lessonSidebarMaxWidth(viewportWidth),
    Math.max(LESSON_SIDEBAR_MIN_WIDTH, Math.round(width)),
  );
}
