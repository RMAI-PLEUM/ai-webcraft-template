import type { LessonProgressStatus } from '@lms/contracts';

export const RESUME_END_THRESHOLD_SECONDS = 5;
export const CHECKPOINT_POSITION_TOLERANCE_SECONDS = 2;

export function progressPercent(completed: number, required: number): number {
  if (required <= 0) return 100;
  return Math.round((Math.min(Math.max(completed, 0), required) / required) * 100);
}

export function checkpointPosition(position: number, duration: number): number {
  if (!Number.isFinite(position) || position < 0) throw new Error('POSITION_INVALID');
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('DURATION_INVALID');
  if (position > duration + CHECKPOINT_POSITION_TOLERANCE_SECONDS) {
    throw new Error('POSITION_OUT_OF_RANGE');
  }
  return Math.min(position, Math.max(0, duration - 0.25));
}

export function resumePosition(input: {
  completed: boolean;
  currentDuration: number;
  currentPosition?: number | null;
  previousPosition?: number | null;
  resumeCompatible: boolean;
}): number {
  const candidate =
    input.currentPosition ?? (input.resumeCompatible ? (input.previousPosition ?? 0) : 0);
  const clamped = Math.min(Math.max(candidate, 0), Math.max(0, input.currentDuration - 0.25));
  if (input.completed && input.currentDuration - clamped <= RESUME_END_THRESHOLD_SECONDS) return 0;
  return clamped;
}

export function mergedLessonStatus(
  left: LessonProgressStatus,
  right: LessonProgressStatus,
): LessonProgressStatus {
  const priority: Record<LessonProgressStatus, number> = {
    NOT_STARTED: 0,
    IN_PROGRESS: 1,
    COMPLETED: 2,
  };
  return priority[left] >= priority[right] ? left : right;
}

export function compatibleMergedPosition(input: {
  leftMediaVersionId: string | null;
  leftPosition: number;
  rightMediaVersionId: string | null;
  rightPosition: number;
}): number | null {
  if (!input.leftMediaVersionId || input.leftMediaVersionId !== input.rightMediaVersionId) {
    return null;
  }
  return Math.max(input.leftPosition, input.rightPosition);
}
