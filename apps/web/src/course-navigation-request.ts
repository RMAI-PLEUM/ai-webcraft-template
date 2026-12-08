/** Keep late course responses from undoing a newer browser/UI navigation. */
export function createCourseNavigationRequest() {
  let active: symbol | null = null;
  return {
    get pending() {
      return active !== null;
    },
    invalidate() {
      active = null;
    },
    begin() {
      if (active !== null) return null;
      const id = Symbol('course-navigation');
      active = id;
      return {
        isCurrent: () => active === id,
        finish() {
          if (active === id) active = null;
        },
      };
    },
  };
}
