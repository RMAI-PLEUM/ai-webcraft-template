import { describe, expect, it, vi } from 'vitest';

import {
  canRecordPlayback,
  mediaErrorRecoveryAction,
  refreshDelayMs,
  reloadUnchangedVideoSource,
  restorePlaybackState,
} from './ProtectedVideo';

describe('media error recovery', () => {
  it('exposes an error instead of keeping an initial or refreshed failed stream loading', () => {
    expect(mediaErrorRecoveryAction(true, 'loading', false)).toBe('error');
    expect(mediaErrorRecoveryAction(true, 'refreshing', true)).toBe('error');
    expect(mediaErrorRecoveryAction(true, 'refreshing', false)).toBe('error');
  });

  it('allows only one automatic retry of a ready stream', () => {
    expect(mediaErrorRecoveryAction(true, 'ready', false)).toBe('retry');
    expect(mediaErrorRecoveryAction(true, 'ready', true)).toBe('error');
    expect(mediaErrorRecoveryAction(true, 'error', false)).toBe('ignore');
    expect(mediaErrorRecoveryAction(false, 'loading', false)).toBe('ignore');
  });

  it('reloads failed media when a newly authorized source URL is unchanged', () => {
    const load = vi.fn();
    expect(reloadUnchangedVideoSource({ load }, '/local.mp4', '/local.mp4')).toBe(true);
    expect(load).toHaveBeenCalledOnce();
  });

  it('leaves initial and changed sources to the normal src lifecycle', () => {
    const load = vi.fn();
    expect(reloadUnchangedVideoSource({ load }, null, '/local.mp4')).toBe(false);
    expect(reloadUnchangedVideoSource({ load }, '/old.mp4', '/new.mp4')).toBe(false);
    expect(reloadUnchangedVideoSource(null, '/local.mp4', '/local.mp4')).toBe(false);
    expect(load).not.toHaveBeenCalled();
  });
});

describe('canRecordPlayback', () => {
  const video = { currentTime: 0, duration: 574, readyState: 4, seeking: false };

  it('rejects source-reset events until refresh/initial resume restoration is ready', () => {
    expect(canRecordPlayback(false, video)).toBe(false);
    expect(canRecordPlayback(true, { ...video, readyState: 0 })).toBe(false);
    expect(canRecordPlayback(true, { ...video, seeking: true })).toBe(false);
  });

  it('accepts a genuine ready rewind to zero and the settled restored position', () => {
    expect(canRecordPlayback(true, video)).toBe(true);
    expect(canRecordPlayback(true, { ...video, currentTime: 86.085247 })).toBe(true);
  });

  it('rejects transient invalid positions/durations', () => {
    expect(canRecordPlayback(true, { ...video, currentTime: NaN })).toBe(false);
    expect(canRecordPlayback(true, { ...video, currentTime: -1 })).toBe(false);
    expect(canRecordPlayback(true, { ...video, duration: NaN })).toBe(false);
    expect(canRecordPlayback(true, { ...video, duration: 0 })).toBe(false);
  });
});

describe('refreshDelayMs', () => {
  it('schedules the refresh at the server-selected time', () => {
    expect(refreshDelayMs('2026-09-19T00:02:00.000Z', Date.parse('2026-09-19T00:00:00Z'))).toBe(
      120_000,
    );
  });

  it('refreshes immediately when the scheduled time is already past', () => {
    expect(refreshDelayMs('2026-09-19T00:00:00.000Z', Date.parse('2026-09-19T00:00:01Z'))).toBe(0);
  });
});

describe('restorePlaybackState', () => {
  it('restores the prior position and resumes only when playback was active', async () => {
    const play = vi.fn().mockResolvedValue(undefined);
    const video = { currentTime: 0, duration: 100, play };

    await expect(restorePlaybackState(video, { resume: true, time: 42.5 })).resolves.toBe(true);

    expect(video.currentTime).toBe(42.5);
    expect(play).toHaveBeenCalledOnce();
  });

  it('clamps the restored position and stays paused when playback was paused', async () => {
    const play = vi.fn().mockResolvedValue(undefined);
    const video = { currentTime: 0, duration: 100, play };

    await expect(restorePlaybackState(video, { resume: false, time: 120 })).resolves.toBe(true);

    expect(video.currentTime).toBe(99.75);
    expect(play).not.toHaveBeenCalled();
  });

  it('reports an autoplay block so the UI can offer tap-to-resume', async () => {
    const play = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    const video = { currentTime: 0, duration: 100, play };

    await expect(restorePlaybackState(video, { resume: true, time: 42.5 })).resolves.toBe(false);
    expect(video.currentTime).toBe(42.5);
  });
});
