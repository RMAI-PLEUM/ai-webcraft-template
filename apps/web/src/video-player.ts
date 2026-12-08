export const playbackSpeeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

/** MP4 files are not adaptive segments; this chooses a conservative starting file. */
export function automaticVideoHeight(
  heights: number[],
  network: { downlink?: number; saveData?: boolean } = {},
): number | null {
  const available = [
    ...new Set(heights.filter((height) => Number.isInteger(height) && height > 0)),
  ].sort((a, b) => a - b);
  if (!available.length) return null;
  const target =
    network.saveData || (network.downlink !== undefined && network.downlink < 2)
      ? 480
      : network.downlink !== undefined && network.downlink >= 6
        ? 1080
        : 720;
  return available.filter((height) => height <= target).at(-1) ?? available[0] ?? null;
}

export function formatVideoTime(seconds: number): string {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const remainder = String(value % 60).padStart(2, '0');
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${remainder}`
    : `${minutes}:${remainder}`;
}

export function clampVideoPosition(position: number, duration: number): number {
  if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(duration, Math.max(0, position));
}

export function bufferedVideoEnd(buffered: TimeRanges, position: number): number {
  for (let index = 0; index < buffered.length; index++) {
    if (buffered.start(index) <= position && position <= buffered.end(index))
      return buffered.end(index);
  }
  return 0;
}

export interface SafariVideoFullscreen {
  webkitEnterFullscreen?: () => void;
  webkitDisplayingFullscreen?: boolean;
  webkitExitFullscreen?: () => void;
}

export async function enterVideoFullscreen(
  frame: { requestFullscreen?: () => Promise<void> },
  video: SafariVideoFullscreen,
): Promise<'custom' | 'native' | 'unavailable'> {
  if (frame.requestFullscreen) {
    try {
      await frame.requestFullscreen();
      return 'custom';
    } catch {
      // Safari can support native video fullscreen even when element fullscreen is unavailable.
    }
  }
  if (video.webkitEnterFullscreen) {
    try {
      video.webkitEnterFullscreen();
      return 'native';
    } catch {
      // Show a recoverable inline message; never fake fullscreen or bypass browser protections.
    }
  }
  return 'unavailable';
}
