import type {
  CourseProgressSummary,
  CourseProtectedResource,
  CourseTree,
  LessonCompletionResponse,
  LessonProgressStatus,
  LessonProgressView,
  LessonStartResponse,
  ProtectedDownloadGrant,
} from '@lms/contracts';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { lessonPosterUrl } from './course-art';
import { shouldAutoCompleteOnEnded } from './lesson-auto-completion';
import { OwnerPreviewVideo } from './OwnerPreviewVideo';
import { ProtectedVideo } from './ProtectedVideo';

interface PlaybackEvent {
  currentTime: number;
  duration: number;
  mediaVersionId: string;
  type: 'ended' | 'pause' | 'play' | 'source-refreshed' | 'time';
}

export interface LessonSessionOptions {
  course: CourseTree;
  initialLessonId?: string | null;
  previewMode?: boolean;
  onLessonChange?: ((lessonId: string) => void) | undefined;
  /** False while a mobile contents menu covers the lesson: nothing starts or plays yet. */
  entered?: boolean;
  /** False pauses the player (for example while a menu covers it). */
  videoActive?: boolean;
}

/**
 * Everything a classroom needs from the server, independent of how it is laid out:
 * course progress, the lesson start/checkpoint/complete calls, the protected video and
 * protected downloads. Each template's classroom arranges these pieces its own way.
 */
export function useLessonSession({
  course,
  initialLessonId = null,
  previewMode = false,
  onLessonChange,
  entered = true,
  videoActive = true,
}: LessonSessionOptions) {
  const lessons = useMemo(() => course.modules.flatMap((module) => module.lessons), [course]);
  const [activeLessonId, setActiveLessonId] = useState(initialLessonId ?? lessons[0]?.id ?? '');
  const [resources, setResources] = useState<CourseProtectedResource[]>([]);
  const [downloadMessage, setDownloadMessage] = useState('');
  const [courseProgress, setCourseProgress] = useState<CourseProgressSummary | null>(null);
  const [progressLoaded, setProgressLoaded] = useState(false);
  const [lessonStartState, setLessonStartState] = useState<{
    lessonId: string;
    result: LessonStartResponse;
  } | null>(null);
  const [progressMessage, setProgressMessage] = useState('');
  const [completing, setCompleting] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loadKey, setLoadKey] = useState(0);
  const [startError, setStartError] = useState(false);
  const [startKey, setStartKey] = useState(0);
  const playbackRef = useRef<PlaybackEvent | null>(null);
  const checkpointSequenceRef = useRef(0);
  const savedPositionRef = useRef(0);
  const activePlaybackSessionRef = useRef<string | null>(null);
  const completingLessonRef = useRef<string | null>(null);
  const activeIndex = Math.max(
    0,
    lessons.findIndex((item) => item.id === activeLessonId),
  );
  const lesson = lessons[activeIndex];
  const lessonStart =
    lessonStartState && lessonStartState.lessonId === lesson?.id ? lessonStartState.result : null;
  const displayProgress = previewMode ? null : courseProgress;
  const lessonProgress =
    displayProgress?.lessons.find((item) => item.lessonId === lesson?.id) ??
    lessonStart?.progress ??
    null;

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [course.id]);

  useEffect(() => {
    if (previewMode) return;
    const controller = new AbortController();
    void Promise.all([
      fetch(`/api/learning/courses/${encodeURIComponent(course.slug)}/resources`, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }),
      fetch(`/api/learning/courses/${encodeURIComponent(course.slug)}/progress`, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }),
    ])
      .then(async ([resourceResponse, progressResponse]) => {
        if (!resourceResponse.ok || !progressResponse.ok)
          throw new Error('Learning details unavailable');
        const body = (await resourceResponse.json()) as { resources: CourseProtectedResource[] };
        setResources(body.resources);
        const progress = (await progressResponse.json()) as CourseProgressSummary;
        setCourseProgress(progress);
        const preferred = initialLessonId ?? progress.continueLessonId;
        if (preferred && lessons.some((item) => item.id === preferred)) {
          setActiveLessonId(preferred);
        }
        if (!controller.signal.aborted) setLoadError(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setProgressLoaded(true);
      });
    return () => controller.abort();
  }, [course.slug, initialLessonId, lessons, loadKey, previewMode]);

  useEffect(() => {
    if (previewMode || !progressLoaded || !lesson || !entered) return;
    const controller = new AbortController();
    playbackRef.current = null;
    checkpointSequenceRef.current = 0;
    savedPositionRef.current = 0;
    activePlaybackSessionRef.current = null;
    void fetch(
      `/api/learning/courses/${encodeURIComponent(course.slug)}/lessons/${encodeURIComponent(lesson.id)}/progress/start`,
      {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        method: 'POST',
        signal: controller.signal,
      },
    )
      .then(async (response) => {
        if (!response.ok) throw new Error('Progress start failed');
        const result = (await response.json()) as LessonStartResponse;
        if (controller.signal.aborted) return;
        activePlaybackSessionRef.current = result.playbackSessionId;
        setLessonStartState({ lessonId: lesson.id, result });
        setStartError(false);
        savedPositionRef.current = result.progress.positionSeconds;
        setCourseProgress((current) =>
          current
            ? {
                ...current,
                lastViewedAt: result.progress.lastViewedAt,
                lessons: current.lessons.map((item) =>
                  item.lessonId === result.progress.lessonId ? result.progress : item,
                ),
              }
            : current,
        );
        setProgressMessage(
          __LMS_DEMO__
            ? 'เว็บตัวอย่าง ไม่บันทึกความคืบหน้า'
            : result.progress.resumePositionSeconds > 0
              ? `เรียนต่อจาก ${Math.floor(result.progress.resumePositionSeconds / 60)}:${String(
                  Math.floor(result.progress.resumePositionSeconds % 60),
                ).padStart(2, '0')}`
              : 'บันทึกความคืบหน้าของบทเรียนนี้อัตโนมัติ',
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setStartError(true);
          setProgressMessage(
            'เชื่อมต่อบทเรียนไม่สำเร็จ ยังไม่ได้บันทึกว่าเรียนจบ กรุณาลองอีกครั้ง',
          );
        }
      });
    return () => controller.abort();
  }, [course.slug, lesson, progressLoaded, startKey, previewMode, entered]);

  const saveCheckpoint = useCallback(
    async (ended = false, keepalive = false) => {
      const playback = playbackRef.current;
      const started = lessonStart;
      // The public demo saves nothing, so it never sends a checkpoint.
      if (
        __LMS_DEMO__ ||
        previewMode ||
        !lesson ||
        !playback ||
        !started?.playbackSessionId ||
        !playback.mediaVersionId
      )
        return;
      const moved = Math.abs(playback.currentTime - savedPositionRef.current);
      if (!ended && moved < 1) return;
      checkpointSequenceRef.current += 1;
      const sequence = checkpointSequenceRef.current;
      try {
        const response = await fetch(
          `/api/learning/courses/${encodeURIComponent(course.slug)}/lessons/${encodeURIComponent(lesson.id)}/progress/checkpoint`,
          {
            body: JSON.stringify({
              ended,
              mediaVersionId: playback.mediaVersionId,
              playbackSessionId: started.playbackSessionId,
              positionSeconds: playback.currentTime,
              sequence,
            }),
            credentials: 'same-origin',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            keepalive,
            method: 'POST',
          },
        );
        if (!response.ok) throw new Error('Checkpoint failed');
        const result = (await response.json()) as {
          accepted: boolean;
          progress: LessonProgressView;
        };
        if (result.accepted) {
          if (
            sequence === checkpointSequenceRef.current &&
            started.playbackSessionId === activePlaybackSessionRef.current
          )
            savedPositionRef.current = playback.currentTime;
          setCourseProgress((current) =>
            current
              ? {
                  ...current,
                  lastViewedAt: result.progress.lastViewedAt,
                  lessons: current.lessons.map((item) =>
                    item.lessonId === result.progress.lessonId ? result.progress : item,
                  ),
                }
              : current,
          );
        }
      } catch {
        setProgressMessage(
          'ยังบันทึกตำแหน่งล่าสุดไม่ได้ ระบบจะลองใหม่เมื่อหยุดวิดีโอหรือช่วงบันทึกถัดไป',
        );
      }
    },
    [course.slug, lesson, lessonStart, previewMode],
  );

  useEffect(() => {
    const persist = () => void saveCheckpoint(false, true);
    const visibility = () => document.visibilityState === 'hidden' && persist();
    window.addEventListener('pagehide', persist);
    window.addEventListener('popstate', persist);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', persist);
      window.removeEventListener('popstate', persist);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [saveCheckpoint]);

  /** Opens a lesson: saves the current position first, then scrolls to the lesson. */
  function selectLesson(id: string, focusTarget = 'lesson-content') {
    void saveCheckpoint(false, true);
    setActiveLessonId(id);
    onLessonChange?.(id);
    window.scrollTo({ top: 0, behavior: 'instant' });
    window.requestAnimationFrame(() =>
      document.getElementById(focusTarget)?.focus({ preventScroll: true }),
    );
  }

  function handlePlayback(event: PlaybackEvent) {
    playbackRef.current = event;
    if (event.type === 'time' && Math.abs(event.currentTime - savedPositionRef.current) >= 30) {
      void saveCheckpoint();
    } else if (event.type === 'pause' || event.type === 'source-refreshed') {
      void saveCheckpoint();
    } else if (event.type === 'ended') {
      if (
        shouldAutoCompleteOnEnded({
          nextEnabled: true,
          previewMode,
          status: lessonProgress?.status,
          type: event.type,
        })
      ) {
        void markLessonComplete(false);
      } else {
        void saveCheckpoint(true);
      }
    }
  }

  async function markLessonComplete(advance: boolean) {
    if (previewMode || !lesson || !lessonStart || completingLessonRef.current === lesson.id) return;
    if (lessonProgress?.status === 'COMPLETED') {
      if (advance && activeIndex < lessons.length - 1) selectLesson(lessons[activeIndex + 1]!.id);
      return;
    }
    const completedLessonId = lesson.id;
    completingLessonRef.current = completedLessonId;
    setCompleting(true);
    await saveCheckpoint(true);
    try {
      const response = await fetch(
        `/api/learning/courses/${encodeURIComponent(course.slug)}/lessons/${encodeURIComponent(completedLessonId)}/complete`,
        { credentials: 'same-origin', headers: { Accept: 'application/json' }, method: 'POST' },
      );
      if (!response.ok) throw new Error('Completion failed');
      const result = (await response.json()) as LessonCompletionResponse;
      setCourseProgress(result.courseProgress);
      setProgressMessage('เรียนจบบทนี้แล้ว บันทึกความคืบหน้าเรียบร้อย');
      if (advance && result.nextLessonId) selectLesson(result.nextLessonId);
    } catch {
      setProgressMessage('ยังบันทึกการเรียนจบไม่ได้ กรุณาลองอีกครั้ง');
    } finally {
      completingLessonRef.current = null;
      setCompleting(false);
    }
  }

  async function downloadResource(resource: CourseProtectedResource) {
    setDownloadMessage(`กำลังเตรียม ${resource.displayName}…`);
    try {
      const response = await fetch(
        `/api/learning/courses/${encodeURIComponent(course.slug)}/resources/${encodeURIComponent(resource.mediaId)}/download`,
        { credentials: 'same-origin', headers: { Accept: 'application/json' } },
      );
      if (!response.ok) throw new Error('Download authorization failed.');
      const grant = (await response.json()) as ProtectedDownloadGrant;
      setDownloadMessage(`${resource.displayName} พร้อมดาวน์โหลดแล้ว`);
      window.location.assign(grant.url);
    } catch {
      setDownloadMessage('ดาวน์โหลดไฟล์ไม่ได้ กรุณาลองอีกครั้ง');
    }
  }

  function statusOf(lessonId: string): LessonProgressStatus | undefined {
    return displayProgress?.lessons.find((item) => item.lessonId === lessonId)?.status;
  }

  const video: ReactNode =
    lesson?.videoMediaId && entered ? (
      previewMode ? (
        <OwnerPreviewVideo
          key={lesson.id}
          courseSlug={course.slug}
          lessonId={lesson.id}
          previewMediaId={lesson.videoMediaId}
          title={lesson.title}
          poster={lessonPosterUrl(course, lesson, { previewMode: true })}
          active={videoActive}
        />
      ) : lessonStart ? (
        <ProtectedVideo
          courseSlug={course.slug}
          key={lesson.id}
          lessonId={lesson.id}
          onPlaybackEvent={handlePlayback}
          resumeAtSeconds={lessonStart.progress.resumePositionSeconds}
          title={lesson.title}
          poster={lessonPosterUrl(course, lesson)}
          active={videoActive}
        />
      ) : (
        <div className="video-placeholder" role="status">
          <p>{startError ? 'เปิดวิดีโอไม่สำเร็จ กรุณาลองอีกครั้ง' : 'กำลังเตรียมวิดีโอ…'}</p>
          {startError && (
            <button className="secondary-button" onClick={() => setStartKey((key) => key + 1)}>
              ลองอีกครั้ง
            </button>
          )}
        </div>
      )
    ) : null;

  // A file with its own button inside a lesson is not listed again under every lesson.
  const courseWideResources = resources.filter(
    ({ mediaId }) =>
      !lessons.some(({ content }) =>
        content.some(
          (block) => block.type === 'link' && block.url.endsWith(`/resources/${mediaId}/download`),
        ),
      ),
  );

  const completeDisabled =
    completing || lessonProgress?.status === 'COMPLETED' || previewMode || !lessonStart;

  return {
    lessons,
    lesson,
    activeIndex,
    activeLessonId,
    previous: lessons[activeIndex - 1] ?? null,
    next: lessons[activeIndex + 1] ?? null,
    displayProgress,
    lessonProgress,
    lessonStart,
    progressMessage,
    completing,
    completeDisabled,
    loadError,
    retryLoad: () => setLoadKey((key) => key + 1),
    resources: courseWideResources,
    downloadMessage,
    downloadResource,
    selectLesson,
    markLessonComplete,
    saveCheckpoint,
    statusOf,
    video,
  };
}

export type LessonSession = ReturnType<typeof useLessonSession>;
