import { describe, expect, it } from 'vitest';

import { lockedPublicCourseFallback } from './App';
import { CourseOpeningError } from './course-opening';

describe('locked public course fallback', () => {
  it('shows the public course page for an entitled-course 403', () => {
    const denied = new CourseOpeningError('http', 403);
    expect(lockedPublicCourseFallback(denied, 'sample-course')).toBe('sample-course');
  });

  it('does not mask authentication, missing course or network errors', () => {
    for (const cause of [
      new CourseOpeningError('http', 401),
      new CourseOpeningError('http', 404),
      new CourseOpeningError('network'),
      new Error('unknown'),
    ]) {
      expect(lockedPublicCourseFallback(cause, 'sample-course')).toBeNull();
    }
  });
});
