import { describe, expect, it } from 'vitest';

import { learnerReturnTo, signedOutPublicCourseSlug } from './LearnerEntryGate';

describe('learner entry destination', () => {
  it('preserves only internal course destinations', () => {
    expect(learnerReturnTo('/')).toBe('/');
    expect(learnerReturnTo('/courses')).toBe('/courses');
    expect(learnerReturnTo('/courses/sample-course')).toBe('/courses/sample-course');
    expect(learnerReturnTo('/courses/%E0%A4%A')).toBe('/');
    expect(learnerReturnTo('//attacker.example')).toBe('/');
    expect(learnerReturnTo('/learn/sample?lesson=lesson-12')).toBe(
      '/learn/sample?lesson=lesson-12',
    );
    expect(learnerReturnTo('/unknown-page')).toBe('/');
  });

  it('allows a public course detail only for an internal course path', () => {
    expect(signedOutPublicCourseSlug('/courses/sample-course')).toBe('sample-course');
    expect(signedOutPublicCourseSlug('/courses/sample/lesson')).toBeNull();
    expect(signedOutPublicCourseSlug('//attacker.example/courses/sample-course')).toBeNull();
  });
});
