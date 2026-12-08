import type { ApiErrorBody, VideoPlaybackGrant } from '@lms/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { VideoPlayer } from './VideoPlayer';
import { automaticVideoHeight } from './video-player';

type PlayerState = 'error' | 'loading' | 'ready' | 'refreshing';

/** A course-menu transition pauses, but never seeks or automatically resumes playback. */
export function pauseForNavigation(
  video: { pause: () => void } | null,
  pendingRestore: { resume: boolean } | null,
): void {
  video?.pause();
  if (pendingRestore) pendingRestore.resume = false;
}

export function mediaErrorRecoveryAction(
  hasGrant: boolean,
  state: PlayerState,
  alreadyRetried: boolean,
): 'ignore' | 'retry' | 'error' {
  if (!hasGrant || state === 'error') return 'ignore';
  return state === 'ready' && !alreadyRetried ? 'retry' : 'error';
}

export function reloadUnchangedVideoSource(
  video: { load: () => void } | null,
  previousUrl: string | null,
  nextUrl: string,
): boolean {
  if (!video || previousUrl !== nextUrl) return false;
  video.load();
  return true;
}

class PlaybackGrantError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'PlaybackGrantError';
  }
}

export function refreshDelayMs(refreshAt: string, now = Date.now()): number {
  return Math.max(0, Date.parse(refreshAt) - now);
}

interface RestorableVideo {
  currentTime: number;
  duration: number;
  play: () => Promise<unknown>;
}

export function canRecordPlayback(
  ready: boolean,
  video: { currentTime: number; duration: number; readyState: number; seeking: boolean },
): boolean {
  return (
    ready &&
    !video.seeking &&
    video.readyState >= 1 &&
    Number.isFinite(video.currentTime) &&
    video.currentTime >= 0 &&
    Number.isFinite(video.duration) &&
    video.duration > 0
  );
}

export async function restorePlaybackState(
  video: RestorableVideo,
  restore: { resume: boolean; time: number },
): Promise<boolean> {
  const maximum = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.25) : 0;
  video.currentTime = Math.min(restore.time, maximum);
  if (!restore.resume) return true;
  try {
    await video.play();
    return true;
  } catch {
    return false;
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof PlaybackGrantError) {
    if (error.status === 401) return 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบอีกครั้งเพื่อดูต่อ';
    if (error.status === 403) return 'ยังเปิดวิดีโอนี้ไม่ได้ โปรดกลับไปตรวจสอบคอร์สของคุณ';
    if (error.status === 503) return 'วิดีโอยังไม่พร้อม กรุณารอสักครู่แล้วลองอีกครั้ง';
  }
  return 'เปิดวิดีโอไม่สำเร็จ ตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง';
}

export function playbackGrantPath(
  courseSlug: string,
  lessonId: string,
  previewMediaId: string | null = null,
  freePreview = false,
): string {
  if (previewMediaId) return `/api/admin/media/${encodeURIComponent(previewMediaId)}/preview`;
  const lessonPath = `/api/learning/courses/${encodeURIComponent(courseSlug)}`;
  return freePreview
    ? `${lessonPath}/preview/${encodeURIComponent(lessonId)}/video-playback`
    : `${lessonPath}/lessons/${encodeURIComponent(lessonId)}/video-playback`;
}

async function requestPlaybackGrant(
  courseSlug: string,
  lessonId: string,
  signal: AbortSignal,
  previewMediaId: string | null,
  freePreview = false,
): Promise<VideoPlaybackGrant> {
  const response = await fetch(
    playbackGrantPath(courseSlug, lessonId, previewMediaId, freePreview),
    {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
    throw new PlaybackGrantError(
      body?.error.message ?? 'Playback authorization failed',
      response.status,
    );
  }
  return response.json() as Promise<VideoPlaybackGrant>;
}

interface ProtectedVideoProps {
  active?: boolean;
  courseSlug: string;
  resumeAtSeconds?: number;
  resumeForMediaVersion?: ((mediaVersionId: string) => number) | undefined;
  lessonId: string;
  onPlaybackEvent?: (event: {
    currentTime: number;
    duration: number;
    mediaVersionId: string;
    type: 'ended' | 'pause' | 'play' | 'source-refreshed' | 'time';
  }) => void;
  title: string;
  previewMediaId?: string | null;
  /** Free-preview lesson for a signed-in member who has not bought the course. */
  freePreview?: boolean;
  /** Still shown before playback (and while the grant loads), fitted like the video. */
  poster?: string | null;
}

export function ProtectedVideo({
  active = true,
  courseSlug,
  lessonId,
  onPlaybackEvent,
  resumeAtSeconds = 0,
  resumeForMediaVersion,
  title,
  previewMediaId = null,
  freePreview = false,
  poster = null,
}: ProtectedVideoProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const activeRef = useRef(active);
  const abortRef = useRef<AbortController | null>(null);
  const refreshTimerRef = useRef<number | null>(null);
  const restoreRef = useRef<{ resume: boolean; time: number } | null>(null);
  const mediaRetryRef = useRef(false);
  const initialResumeAppliedRef = useRef(false);
  const playbackReadyRef = useRef(false);
  const previousSourceRef = useRef<string | null>(null);
  const [grant, setGrant] = useState<VideoPlaybackGrant | null>(null);
  const [message, setMessage] = useState('กำลังเตรียมวิดีโอ…');
  const [state, setState] = useState<PlayerState>('loading');
  const [resumeRequired, setResumeRequired] = useState(false);
  const [qualityPreference, setQualityPreference] = useState<'auto' | number>('auto');
  const qualities = grant?.qualities ?? [];
  const network =
    typeof navigator === 'undefined'
      ? undefined
      : (navigator as Navigator & { connection?: { downlink?: number; saveData?: boolean } })
          .connection;
  const automaticHeight = automaticVideoHeight(
    qualities.map((quality) => quality.height),
    network,
  );
  const selectedQuality =
    qualities.find((quality) => quality.height === qualityPreference) ??
    qualities.find((quality) => quality.height === automaticHeight);
  const sourceUrl = selectedQuality?.url ?? grant?.url ?? null;

  useEffect(() => {
    activeRef.current = active;
    if (!active) pauseForNavigation(videoRef.current, restoreRef.current);
  }, [active]);

  const authorize = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const video = videoRef.current;
    if (video) {
      // Do not replace an in-flight restore with the source-reset position (often zero).
      if (playbackReadyRef.current || !restoreRef.current) {
        restoreRef.current = {
          resume: activeRef.current && playbackReadyRef.current && !video.paused && !video.ended,
          time: playbackReadyRef.current ? video.currentTime : resumeAtSeconds,
        };
      }
      playbackReadyRef.current = false;
      setState('refreshing');
      setMessage('กำลังเชื่อมต่อวิดีโอใหม่จากตำแหน่งเดิม…');
    } else {
      setState('loading');
      setMessage('กำลังเตรียมวิดีโอ…');
    }

    try {
      const nextGrant = await requestPlaybackGrant(
        courseSlug,
        lessonId,
        controller.signal,
        previewMediaId,
        freePreview,
      );
      if (controller.signal.aborted) return;
      setGrant(nextGrant);
    } catch (error) {
      if (controller.signal.aborted) return;
      setState('error');
      setMessage(errorMessage(error));
    }
  }, [courseSlug, lessonId, resumeAtSeconds, previewMediaId, freePreview]);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    restoreRef.current = null;
    mediaRetryRef.current = false;
    initialResumeAppliedRef.current = false;
    playbackReadyRef.current = false;
    void requestPlaybackGrant(courseSlug, lessonId, controller.signal, previewMediaId, freePreview)
      .then((nextGrant) => {
        if (!controller.signal.aborted) setGrant(nextGrant);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState('error');
        setMessage(errorMessage(error));
      });
    return () => {
      controller.abort();
      if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current);
    };
  }, [courseSlug, lessonId, previewMediaId, freePreview]);

  useEffect(() => {
    if (!sourceUrl) return;
    // A retry can receive the same presigned URL; unchanged src does not reload failed media.
    reloadUnchangedVideoSource(videoRef.current, previousSourceRef.current, sourceUrl);
    previousSourceRef.current = sourceUrl;
  }, [sourceUrl]);

  function chooseQuality(next: 'auto' | number) {
    if (next === qualityPreference) return;
    const nextHeight = next === 'auto' ? automaticHeight : next;
    const nextSource =
      qualities.find((quality) => quality.height === nextHeight)?.url ?? grant?.url;
    const video = videoRef.current;
    if (video && nextSource && nextSource !== sourceUrl) {
      restoreRef.current = {
        resume: activeRef.current && playbackReadyRef.current && !video.paused && !video.ended,
        time: playbackReadyRef.current ? video.currentTime : resumeAtSeconds,
      };
      playbackReadyRef.current = false;
      setState('refreshing');
      setMessage('กำลังเปลี่ยนความละเอียดจากตำแหน่งเดิม…');
    }
    setQualityPreference(next);
  }

  useEffect(() => {
    if (!grant) return;
    if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = window.setTimeout(
      () => void authorize(),
      refreshDelayMs(grant.refreshAt),
    );
    return () => {
      if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current);
    };
  }, [authorize, grant]);

  async function restorePosition() {
    const video = videoRef.current;
    if (!video) return;
    const restore = restoreRef.current;
    const initialPosition =
      grant && previewMediaId && resumeForMediaVersion
        ? resumeForMediaVersion(grant.mediaVersionId)
        : resumeAtSeconds;
    let resumedFromSavedPosition = false;
    if (restore) {
      restoreRef.current = null;
      const resumed = await restorePlaybackState(video, {
        ...restore,
        resume: restore.resume && activeRef.current,
      });
      setResumeRequired(!resumed);
    } else if (!initialResumeAppliedRef.current && initialPosition > 0) {
      initialResumeAppliedRef.current = true;
      await restorePlaybackState(video, { resume: false, time: initialPosition });
      resumedFromSavedPosition = true;
      setMessage(
        `เรียนต่อจาก ${Math.floor(initialPosition / 60)}:${String(
          Math.floor(initialPosition % 60),
        ).padStart(2, '0')}.`,
      );
    }
    mediaRetryRef.current = false;
    playbackReadyRef.current = true;
    setState('ready');
    if (restore) emitPlaybackEvent(video, 'source-refreshed');
    if (!resumedFromSavedPosition) setMessage('พร้อมเล่นวิดีโอ');
  }

  function emitPlaybackEvent(
    video: HTMLVideoElement,
    type: 'ended' | 'pause' | 'play' | 'source-refreshed' | 'time',
  ) {
    // Source replacement emits time/pause events before metadata and seek restoration.
    // These are transport artifacts, not the learner choosing to rewind to zero.
    if (!grant || !canRecordPlayback(playbackReadyRef.current, video)) return;
    onPlaybackEvent?.({
      currentTime: video.currentTime,
      duration: video.duration,
      mediaVersionId: grant.mediaVersionId,
      type,
    });
  }

  function recoverFromMediaError() {
    const action = mediaErrorRecoveryAction(Boolean(grant), state, mediaRetryRef.current);
    if (action === 'ignore') return;
    if (action === 'error') {
      abortRef.current?.abort();
      if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current);
      playbackReadyRef.current = false;
      setResumeRequired(false);
      setState('error');
      setMessage(errorMessage(null));
      return;
    }
    mediaRetryRef.current = true;
    void authorize();
  }

  return (
    <section
      className={`protected-video is-${state}`}
      aria-busy={state === 'loading' || state === 'refreshing'}
      aria-label={`Video: ${title}`}
    >
      {grant ? (
        <VideoPlayer
          title={title}
          transportReady={state === 'ready'}
          qualities={qualities.map((quality) => quality.height)}
          qualityPreference={qualityPreference}
          activeQuality={selectedQuality?.height ?? null}
          onQualityChange={chooseQuality}
          onError={recoverFromMediaError}
          onEnded={(event) => emitPlaybackEvent(event.currentTarget, 'ended')}
          onLoadedMetadata={() => void restorePosition()}
          onPause={(event) => emitPlaybackEvent(event.currentTarget, 'pause')}
          onPlay={(event) => {
            if (!activeRef.current) {
              event.currentTarget.pause();
              return;
            }
            setResumeRequired(false);
            emitPlaybackEvent(event.currentTarget, 'play');
          }}
          onSeeked={(event) => emitPlaybackEvent(event.currentTarget, 'time')}
          onTimeUpdate={(event) => emitPlaybackEvent(event.currentTarget, 'time')}
          playsInline
          preload="metadata"
          poster={poster ?? undefined}
          videoRef={videoRef}
          src={sourceUrl ?? grant.url}
        />
      ) : (
        <div className="video-frame">
          {poster && <img className="video-poster" src={poster} alt="" aria-hidden="true" />}
          <div className="video-loading" aria-hidden="true">
            <span />
          </div>
        </div>
      )}
      <div className="video-status" aria-live="polite">
        <span className="status-dot" aria-hidden="true" />
        <p>{message}</p>
        {state === 'error' && (
          <button type="button" onClick={() => void authorize()}>
            ลองอีกครั้ง
          </button>
        )}
        {resumeRequired && (
          <button
            type="button"
            onClick={() => {
              const video = videoRef.current;
              if (video) void video.play();
            }}
          >
            แตะเพื่อเล่นต่อ
          </button>
        )}
      </div>
    </section>
  );
}
