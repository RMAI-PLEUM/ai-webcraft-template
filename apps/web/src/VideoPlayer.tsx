import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
  type VideoHTMLAttributes,
} from 'react';

import {
  bufferedVideoEnd,
  clampVideoPosition,
  enterVideoFullscreen,
  formatVideoTime,
  playbackSpeeds,
  type SafariVideoFullscreen,
} from './video-player';
import './video-player.css';
import { mediaControlsList, useMediaDownloadAllowed } from './MediaProtection';

const subscribeToHydration = () => () => {};
const clientHydrated = () => true;
const serverHydrated = () => false;

type IconName =
  'play' | 'pause' | 'volume' | 'muted' | 'settings' | 'speed' | 'fullscreen' | 'exit';

function PlayerIcon({ name }: { name: IconName }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {name === 'play' && <path d="m8 5 11 7-11 7z" fill="currentColor" stroke="none" />}
      {name === 'pause' && <path d="M7 5h4v14H7zm6 0h4v14h-4z" fill="currentColor" stroke="none" />}
      {(name === 'volume' || name === 'muted') && <path d="M11 4 6 8H3v8h3l5 4z" />}
      {name === 'volume' && <path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />}
      {name === 'muted' && <path d="m16 9 5 6m0-6-5 6" />}
      {name === 'settings' && (
        <>
          <circle cx="12" cy="12" r="6.5" />
          <circle cx="12" cy="12" r="2.4" />
          <path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9 7 7m10 10 2.1 2.1m0-14.2L17 7M7 17l-2.1 2.1" />
        </>
      )}
      {name === 'speed' && (
        <>
          <path d="m3.5 5.5 8 6.5-8 6.5z" fill="currentColor" stroke="none" />
          <path d="m11.5 5.5 8 6.5-8 6.5z" fill="currentColor" stroke="none" />
        </>
      )}
      {name === 'fullscreen' && <path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6" />}
      {name === 'exit' && <path d="M3 9h6V3m6 0v6h6M9 21v-6H3m12 6v-6h6" />}
    </svg>
  );
}

interface VideoPlayerProps extends Omit<VideoHTMLAttributes<HTMLVideoElement>, 'controls'> {
  videoRef: RefObject<HTMLVideoElement | null>;
  title: string;
  transportReady: boolean;
  qualities?: number[];
  qualityPreference?: 'auto' | number;
  activeQuality?: number | null;
  onQualityChange?: (quality: 'auto' | number) => void;
}

export function VideoPlayer({
  videoRef,
  title,
  transportReady,
  qualities = [],
  qualityPreference = 'auto',
  activeQuality = null,
  onQualityChange,
  ...videoProps
}: VideoPlayerProps) {
  const downloadAllowed = useMediaDownloadAllowed();
  const enhanced = useSyncExternalStore(subscribeToHydration, clientHydrated, serverHydrated);
  const frameRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const qualityButtonRef = useRef<HTMLButtonElement>(null);
  const speedButtonRef = useRef<HTMLButtonElement>(null);
  const preferredSpeedRef = useRef(1);
  const lastVolumeRef = useRef(1);
  const lastMouseRevealRef = useRef(0);
  const hideTimerRef = useRef<number | null>(null);
  const revealOnlyRef = useRef(false);
  const qualityMenuId = useId();
  const speedMenuId = useId();
  const [media, setMedia] = useState({
    paused: true,
    duration: 0,
    time: 0,
    buffered: 0,
    muted: false,
    volume: 1,
    speed: 1,
    waiting: false,
  });
  const [revealed, setRevealed] = useState(true);
  const [focusWithin, setFocusWithin] = useState(false);
  const [openMenu, setOpenMenu] = useState<'quality' | 'speed' | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [interaction, setInteraction] = useState(0);
  const controlsVisible =
    revealed ||
    media.paused ||
    media.waiting ||
    openMenu !== null ||
    focusWithin ||
    !transportReady ||
    Boolean(feedback);
  const usable = transportReady && media.duration > 0;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let active = true;
    let waiting = false;
    const sync = () => {
      if (!active) return;
      setMedia({
        paused: video.paused || video.ended,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        time: Number.isFinite(video.currentTime) ? video.currentTime : 0,
        buffered: bufferedVideoEnd(video.buffered, video.currentTime),
        muted: video.muted,
        volume: video.volume,
        speed: video.playbackRate,
        waiting,
      });
    };
    const onWaiting = () => {
      waiting = true;
      sync();
    };
    const onReady = () => {
      waiting = false;
      sync();
    };
    const onMetadata = () => {
      // Source refresh must preserve the user's speed without replacing the video or transport hooks.
      video.playbackRate = preferredSpeedRef.current;
      sync();
    };
    const onRate = () => {
      // Loading an expiring replacement source may reset rate before metadata arrives.
      if (video.readyState > 0) preferredSpeedRef.current = video.playbackRate;
      sync();
    };
    const events = [
      'play',
      'pause',
      'ended',
      'timeupdate',
      'durationchange',
      'progress',
      'volumechange',
    ] as const;
    for (const event of events) video.addEventListener(event, sync);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('seeking', onWaiting);
    video.addEventListener('seeked', onReady);
    video.addEventListener('playing', onReady);
    video.addEventListener('canplay', onReady);
    video.addEventListener('loadedmetadata', onMetadata);
    video.addEventListener('ratechange', onRate);
    queueMicrotask(sync);
    return () => {
      active = false;
      for (const event of events) video.removeEventListener(event, sync);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('seeking', onWaiting);
      video.removeEventListener('seeked', onReady);
      video.removeEventListener('playing', onReady);
      video.removeEventListener('canplay', onReady);
      video.removeEventListener('loadedmetadata', onMetadata);
      video.removeEventListener('ratechange', onRate);
    };
  }, [videoRef]);

  useEffect(() => {
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    if (
      !media.paused &&
      !media.waiting &&
      openMenu === null &&
      !focusWithin &&
      transportReady &&
      !feedback
    ) {
      hideTimerRef.current = window.setTimeout(() => setRevealed(false), 3000);
    }
    return () => {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    };
  }, [media.paused, media.waiting, openMenu, focusWithin, transportReady, feedback, interaction]);

  useEffect(() => {
    const video = videoRef.current as (HTMLVideoElement & SafariVideoFullscreen) | null;
    const sync = () =>
      setFullscreen(
        document.fullscreenElement === frameRef.current ||
          Boolean(video?.webkitDisplayingFullscreen),
      );
    document.addEventListener('fullscreenchange', sync);
    video?.addEventListener('webkitbeginfullscreen', sync);
    video?.addEventListener('webkitendfullscreen', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      video?.removeEventListener('webkitbeginfullscreen', sync);
      video?.removeEventListener('webkitendfullscreen', sync);
    };
  }, [videoRef]);

  useEffect(() => {
    if (!openMenu) return;
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !settingsRef.current?.contains(event.target) &&
        !qualityButtonRef.current?.contains(event.target) &&
        !speedButtonRef.current?.contains(event.target)
      )
        setOpenMenu(null);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [openMenu]);

  function reveal() {
    setRevealed(true);
    setInteraction((value) => value + 1);
  }

  async function togglePlayback() {
    const video = videoRef.current;
    if (!video || !usable) return;
    reveal();
    setFeedback('');
    if (!video.paused && !video.ended) video.pause();
    else {
      try {
        await video.play();
      } catch {
        setFeedback('ยังเล่นไม่ได้ กรุณาแตะเล่นอีกครั้ง');
      }
    }
  }

  function seek(position: number) {
    const video = videoRef.current;
    if (!video || !usable) return;
    video.currentTime = clampVideoPosition(position, video.duration);
    reveal();
  }

  function toggleMute() {
    const video = videoRef.current;
    if (!video) return;
    if (video.muted || video.volume === 0) {
      video.muted = false;
      if (video.volume === 0) video.volume = lastVolumeRef.current;
    } else {
      lastVolumeRef.current = video.volume;
      video.muted = true;
    }
    reveal();
  }

  async function toggleFullscreen() {
    const frame = frameRef.current;
    const video = videoRef.current as (HTMLVideoElement & SafariVideoFullscreen) | null;
    if (!frame || !video) return;
    setFeedback('');
    try {
      if (document.fullscreenElement === frame) await document.exitFullscreen();
      else if (video.webkitDisplayingFullscreen && video.webkitExitFullscreen)
        video.webkitExitFullscreen();
      else if ((await enterVideoFullscreen(frame, video)) === 'unavailable')
        setFeedback('เบราว์เซอร์นี้ยังเปิดเต็มจอไม่ได้ ลองใช้แนวนอน');
    } catch {
      setFeedback('เปิดเต็มจอไม่สำเร็จ กรุณาลองอีกครั้ง');
    }
    reveal();
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && openMenu) {
      event.preventDefault();
      setOpenMenu(null);
      (openMenu === 'quality' ? qualityButtonRef : speedButtonRef).current?.focus();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target as HTMLElement;
    if (target !== frameRef.current && !target.classList.contains('player-surface')) return;
    const key = event.key.toLowerCase();
    if (![' ', 'k', 'arrowleft', 'arrowright', 'm', 'f'].includes(key)) return;
    event.preventDefault();
    if (key === ' ' || key === 'k') void togglePlayback();
    if (key === 'arrowleft') seek(media.time - 5);
    if (key === 'arrowright') seek(media.time + 5);
    if (key === 'm') toggleMute();
    if (key === 'f') void toggleFullscreen();
  }

  const timelineStyle = {
    '--played': `${media.duration ? Math.min(100, (media.time / media.duration) * 100) : 0}%`,
    '--buffered': `${media.duration ? Math.min(100, (media.buffered / media.duration) * 100) : 0}%`,
  } as CSSProperties;

  return (
    <div
      className={`video-frame custom-video-player ${controlsVisible ? 'controls-visible' : 'controls-hidden'}${media.paused && media.time === 0 ? ' is-unstarted' : ''}`}
      ref={frameRef}
      onKeyDown={keyboard}
      onPointerMove={(event) => {
        if (event.pointerType === 'mouse' && Date.now() - lastMouseRevealRef.current > 250) {
          lastMouseRevealRef.current = Date.now();
          reveal();
        }
      }}
      onPointerDown={(event) => {
        revealOnlyRef.current = event.pointerType !== 'mouse' && !controlsVisible;
        setFocusWithin(false);
        reveal();
      }}
      onFocusCapture={(event) => {
        setFocusWithin(event.target.matches(':focus-visible'));
        reveal();
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusWithin(false);
      }}
    >
      <video
        {...videoProps}
        controlsList={mediaControlsList(downloadAllowed, videoProps.controlsList)}
        controls={!enhanced}
        ref={videoRef}
        aria-label={title}
      />
      {enhanced && (
        <>
          <button
            type="button"
            className="player-surface"
            aria-label={media.paused ? 'เล่นวิดีโอ' : 'หยุดวิดีโอชั่วคราว'}
            disabled={!usable}
            onClick={() => {
              if (revealOnlyRef.current) {
                revealOnlyRef.current = false;
                reveal();
              } else void togglePlayback();
            }}
          >
            {media.paused && usable && media.time === 0 && (
              <span className="player-big-play">
                <PlayerIcon name="play" />
              </span>
            )}
          </button>
          {(media.waiting || !transportReady) && (
            <div className="player-buffering" aria-hidden="true">
              <span />
            </div>
          )}
          <div className="player-controls" inert={!controlsVisible} aria-label="ควบคุมวิดีโอ">
            <div className="player-toolbar">
              <button
                type="button"
                className="player-button"
                aria-label={media.paused ? 'เล่น' : 'หยุดชั่วคราว'}
                disabled={!usable}
                onClick={() => void togglePlayback()}
              >
                <PlayerIcon name={media.paused ? 'play' : 'pause'} />
              </button>
              <span className="player-time" aria-hidden="true">
                {formatVideoTime(media.time)} / {formatVideoTime(media.duration)}
              </span>
              <div className="player-toolbar-spacer" />
              <button
                type="button"
                className="player-button"
                aria-label={media.muted || media.volume === 0 ? 'เปิดเสียง' : 'ปิดเสียง'}
                aria-pressed={media.muted}
                onClick={toggleMute}
              >
                <PlayerIcon name={media.muted || media.volume === 0 ? 'muted' : 'volume'} />
              </button>
              <input
                className="player-volume"
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={media.muted ? 0 : media.volume}
                aria-label="ระดับเสียง"
                onChange={(event) => {
                  const video = videoRef.current;
                  if (video) {
                    video.volume = Number(event.target.value);
                    video.muted = video.volume === 0;
                    if (video.volume > 0) lastVolumeRef.current = video.volume;
                  }
                  reveal();
                }}
              />
              <button
                type="button"
                className="player-button player-mode-button"
                ref={qualityButtonRef}
                aria-label={`เลือกความละเอียดวิดีโอ${activeQuality ? ` ปัจจุบัน ${activeQuality}p` : ''}`}
                aria-expanded={openMenu === 'quality'}
                aria-controls={qualityMenuId}
                onClick={() => {
                  setOpenMenu((value) => (value === 'quality' ? null : 'quality'));
                  reveal();
                }}
              >
                <PlayerIcon name="settings" />
              </button>
              <button
                type="button"
                className="player-button player-mode-button"
                ref={speedButtonRef}
                aria-label={`เลือกความเร็วในการเล่น ปัจจุบัน ${media.speed} เท่า`}
                aria-expanded={openMenu === 'speed'}
                aria-controls={speedMenuId}
                onClick={() => {
                  setOpenMenu((value) => (value === 'speed' ? null : 'speed'));
                  reveal();
                }}
              >
                <PlayerIcon name="speed" />
                {media.speed !== 1 && <span className="player-rate-badge">{media.speed}×</span>}
              </button>
              <button
                type="button"
                className="player-button"
                aria-label={fullscreen ? 'ออกจากเต็มจอ' : 'เต็มจอ'}
                disabled={!usable}
                onClick={() => void toggleFullscreen()}
              >
                <PlayerIcon name={fullscreen ? 'exit' : 'fullscreen'} />
              </button>
            </div>
            <input
              className="player-seek"
              type="range"
              min="0"
              max={media.duration || 1}
              step="0.1"
              value={clampVideoPosition(media.time, media.duration)}
              disabled={!usable}
              aria-label="เลื่อนเวลาวิดีโอ"
              aria-valuetext={`${formatVideoTime(media.time)} จาก ${formatVideoTime(media.duration)}`}
              style={timelineStyle}
              onChange={(event) => seek(Number(event.target.value))}
            />
          </div>
          {openMenu && (
            <div
              className="player-settings"
              id={openMenu === 'quality' ? qualityMenuId : speedMenuId}
              ref={settingsRef}
              role="group"
              aria-label={openMenu === 'quality' ? 'ความละเอียดวิดีโอ' : 'ความเร็วในการเล่นวิดีโอ'}
            >
              <header>
                <span>{openMenu === 'quality' ? 'ความละเอียดวิดีโอ' : 'ความเร็วในการเล่น'}</span>
                <button
                  type="button"
                  aria-label={`ปิดเมนู${openMenu === 'quality' ? 'ความละเอียด' : 'ความเร็ว'}`}
                  onClick={() => {
                    setOpenMenu(null);
                    (openMenu === 'quality' ? qualityButtonRef : speedButtonRef).current?.focus();
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m6 6 12 12M18 6 6 18" />
                  </svg>
                </button>
              </header>
              {openMenu === 'quality' ? (
                qualities.length > 1 && onQualityChange ? (
                  <div className="player-quality-options">
                    <p>กำลังเล่น {activeQuality ? `${activeQuality}p` : 'ต้นฉบับ'}</p>
                    <div>
                      <button
                        type="button"
                        aria-pressed={qualityPreference === 'auto'}
                        onClick={() => {
                          onQualityChange('auto');
                          setOpenMenu(null);
                          qualityButtonRef.current?.focus();
                        }}
                      >
                        อัตโนมัติ
                      </button>
                      {qualities.map((height) => (
                        <button
                          type="button"
                          key={height}
                          aria-pressed={qualityPreference === height}
                          onClick={() => {
                            onQualityChange(height);
                            setOpenMenu(null);
                            qualityButtonRef.current?.focus();
                          }}
                        >
                          {height}p
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="player-settings-label">
                    วิดีโอนี้มีความละเอียดเดียว{activeQuality ? ` (${activeQuality}p)` : ''}
                  </p>
                )
              ) : (
                <div className="player-speed-options">
                  {playbackSpeeds.map((speed) => (
                    <button
                      type="button"
                      key={speed}
                      aria-pressed={media.speed === speed}
                      onClick={() => {
                        if (videoRef.current) videoRef.current.playbackRate = speed;
                        preferredSpeedRef.current = speed;
                        setOpenMenu(null);
                        speedButtonRef.current?.focus();
                        reveal();
                      }}
                    >
                      {speed === 1 ? 'ปกติ' : `${speed}×`}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <span className="player-feedback" role="status">
            {feedback}
          </span>
        </>
      )}
    </div>
  );
}
