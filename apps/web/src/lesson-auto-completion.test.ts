import { describe, expect, it } from 'vitest';

import { shouldAutoCompleteOnEnded } from './lesson-auto-completion';

describe('LMS Next video completion gate', () => {
  const ended = {
    nextEnabled: true,
    previewMode: false,
    status: 'IN_PROGRESS',
    type: 'ended',
  } as const;

  it('marks a real LMS Next lesson when its video actually ends', () => {
    expect(shouldAutoCompleteOnEnded(ended)).toBe(true);
  });

  it('does not auto-complete the legacy production build or public walkthrough', () => {
    expect(shouldAutoCompleteOnEnded({ ...ended, nextEnabled: false })).toBe(false);
    expect(shouldAutoCompleteOnEnded({ ...ended, previewMode: true })).toBe(false);
  });

  it('ignores pauses, seeks and already-completed lessons', () => {
    expect(shouldAutoCompleteOnEnded({ ...ended, type: 'pause' })).toBe(false);
    expect(shouldAutoCompleteOnEnded({ ...ended, type: 'time' })).toBe(false);
    expect(shouldAutoCompleteOnEnded({ ...ended, status: 'COMPLETED' })).toBe(false);
  });
});
