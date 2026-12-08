import { describe, expect, it } from 'vitest';

import {
  checkpointPosition,
  compatibleMergedPosition,
  mergedLessonStatus,
  progressPercent,
  resumePosition,
} from './model';

describe('learning progress model', () => {
  it('derives percentage from required lesson completion', () => {
    expect(progressPercent(3, 4)).toBe(75);
    expect(progressPercent(5, 4)).toBe(100);
    expect(progressPercent(0, 0)).toBe(100);
  });

  it('clamps small player drift but rejects impossible positions', () => {
    expect(checkpointPosition(100.5, 100)).toBe(99.75);
    expect(() => checkpointPosition(103, 100)).toThrow('POSITION_OUT_OF_RANGE');
    expect(() => checkpointPosition(-1, 100)).toThrow('POSITION_INVALID');
  });

  it('resumes the same media version but avoids the final frame for a completed lesson', () => {
    expect(
      resumePosition({
        completed: false,
        currentDuration: 120,
        currentPosition: 42,
        resumeCompatible: false,
      }),
    ).toBe(42);
    expect(
      resumePosition({
        completed: true,
        currentDuration: 120,
        currentPosition: 118,
        resumeCompatible: false,
      }),
    ).toBe(0);
  });

  it('starts incompatible replacements at zero and clamps compatible replacements', () => {
    expect(
      resumePosition({
        completed: false,
        currentDuration: 100,
        previousPosition: 75,
        resumeCompatible: false,
      }),
    ).toBe(0);
    expect(
      resumePosition({
        completed: false,
        currentDuration: 60,
        previousPosition: 75,
        resumeCompatible: true,
      }),
    ).toBe(59.75);
  });

  it('implements Q32 merge priority without mixing incompatible media histories', () => {
    expect(mergedLessonStatus('IN_PROGRESS', 'COMPLETED')).toBe('COMPLETED');
    expect(mergedLessonStatus('NOT_STARTED', 'IN_PROGRESS')).toBe('IN_PROGRESS');
    expect(
      compatibleMergedPosition({
        leftMediaVersionId: 'version-1',
        leftPosition: 25,
        rightMediaVersionId: 'version-1',
        rightPosition: 40,
      }),
    ).toBe(40);
    expect(
      compatibleMergedPosition({
        leftMediaVersionId: 'version-1',
        leftPosition: 25,
        rightMediaVersionId: 'version-2',
        rightPosition: 40,
      }),
    ).toBeNull();
  });
});
