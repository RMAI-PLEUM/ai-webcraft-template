import { createElement, createRef } from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { VideoPlayer } from './VideoPlayer';
import {
  bufferedVideoEnd,
  clampVideoPosition,
  enterVideoFullscreen,
  formatVideoTime,
  playbackSpeeds,
  automaticVideoHeight,
} from './video-player';

describe('video player controls', () => {
  it.each([
    [0, '0:00'],
    [9.9, '0:09'],
    [426.433991, '7:06'],
    [3605, '1:00:05'],
    [NaN, '0:00'],
    [Infinity, '0:00'],
    [-1, '0:00'],
  ])('formats %s without invalid or jumping time labels', (seconds, expected) => {
    expect(formatVideoTime(Number(seconds))).toBe(expected);
  });
  it('clamps seek input to a finite valid media timeline', () => {
    expect(clampVideoPosition(80, 40)).toBe(40);
    expect(clampVideoPosition(-1, 40)).toBe(0);
    expect(clampVideoPosition(12.5, 40)).toBe(12.5);
    expect(clampVideoPosition(NaN, 40)).toBe(0);
    expect(clampVideoPosition(12, Infinity)).toBe(0);
    expect(clampVideoPosition(12, 0)).toBe(0);
  });
  it('does not paint a later disconnected buffered range as immediately available', () => {
    const ranges = {
      length: 2,
      start: (index: number) => (index === 0 ? 0 : 80),
      end: (index: number) => (index === 0 ? 40 : 100),
    };
    expect(bufferedVideoEnd(ranges, 12)).toBe(40);
    expect(bufferedVideoEnd(ranges, 90)).toBe(100);
    expect(bufferedVideoEnd(ranges, 50)).toBe(0);
    expect(bufferedVideoEnd({ ...ranges, length: 0 }, 0)).toBe(0);
  });
  it('provides honest speeds without pretending to offer unencoded quality variants', () => {
    expect(playbackSpeeds).toEqual([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  });
  it('keeps quality and playback speed in separate, labelled controls', () => {
    const source = readFileSync(new URL('./VideoPlayer.tsx', import.meta.url), 'utf8');
    expect(source).toContain("openMenu === 'quality'");
    expect(source).toContain("openMenu === 'speed'");
    expect(source).toContain('aria-label={`เลือกความละเอียดวิดีโอ');
    expect(source).toContain('aria-label={`เลือกความเร็วในการเล่น');
    expect(source).toContain("onQualityChange('auto')");
    expect(source).toContain('onQualityChange(height)');
    expect(source).toContain('videoRef.current.playbackRate = speed');
    expect(source).toContain('วิดีโอนี้มีความละเอียดเดียว');
  });
  it('keeps both 44px icon controls and moves time to its own row on narrow players', () => {
    const css = readFileSync(new URL('./video-player.css', import.meta.url), 'utf8');
    expect(css).toContain('min-width: 44px');
    const compact = css.slice(css.indexOf('@container (max-width: 380px)'));
    expect(compact).toContain('flex-wrap: wrap');
    expect(compact).toContain('flex-basis: 100%');
  });
  it('selects only an encoded level and never invents or upscales a quality', () => {
    expect(automaticVideoHeight([480, 720, 1080], { downlink: 1, saveData: true })).toBe(480);
    expect(automaticVideoHeight([480, 720, 1080], { downlink: 3 })).toBe(720);
    expect(automaticVideoHeight([480, 720, 1080], { downlink: 8 })).toBe(1080);
    expect(automaticVideoHeight([540], { downlink: 8 })).toBe(540);
    expect(automaticVideoHeight([])).toBeNull();
  });
  it('retains inline/native controls before enhancement with no credential or transport dependency', () => {
    const html = renderToStaticMarkup(
      createElement(VideoPlayer, {
        videoRef: createRef<HTMLVideoElement>(),
        title: 'บทเรียนทดสอบ',
        transportReady: true,
        src: '/sample.mp4',
        playsInline: true,
        preload: 'metadata',
      }),
    );
    expect(html).toContain('controls=""');
    expect(html).toContain('playsInline=""');
    expect(html).toContain('preload="metadata"');
    expect(html).toContain('aria-label="บทเรียนทดสอบ"');
    expect(html).not.toContain('autoplay');
    expect(html).not.toContain('iframe');
  });
});

describe('video fullscreen', () => {
  it('uses wrapper fullscreen so custom controls stay available', async () => {
    const requestFullscreen = vi.fn().mockResolvedValue(undefined);
    const native = vi.fn();
    expect(
      await enterVideoFullscreen({ requestFullscreen }, { webkitEnterFullscreen: native }),
    ).toBe('custom');
    expect(requestFullscreen).toHaveBeenCalledOnce();
    expect(native).not.toHaveBeenCalled();
  });
  it('supports native Safari video fullscreen when wrapper fullscreen is missing', async () => {
    const native = vi.fn();
    expect(await enterVideoFullscreen({}, { webkitEnterFullscreen: native })).toBe('native');
    expect(native).toHaveBeenCalledOnce();
  });
  it('falls back on a rejected wrapper request without fabricating a fullscreen success', async () => {
    const requestFullscreen = vi.fn().mockRejectedValue(new Error('unsupported'));
    const native = vi.fn();
    expect(
      await enterVideoFullscreen({ requestFullscreen }, { webkitEnterFullscreen: native }),
    ).toBe('native');
    expect(await enterVideoFullscreen({ requestFullscreen }, {})).toBe('unavailable');
    expect(
      await enterVideoFullscreen(
        {},
        {
          webkitEnterFullscreen: () => {
            throw new Error('not ready');
          },
        },
      ),
    ).toBe('unavailable');
  });
});
