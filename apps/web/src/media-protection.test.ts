import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  canDownloadMedia,
  mediaControlsList,
  MediaDownloadAllowed,
  MediaProtection,
  preventMediaSave,
  protectedMediaSelector,
} from './MediaProtection';
import { VideoPlayer } from './VideoPlayer';

describe('media save deterrents (not a substitute for server authorization)', () => {
  it.each(['student', null, undefined, 'owner', 'unknown'])(
    'restricts unverified role %s',
    (role) => {
      expect(canDownloadMedia(role)).toBe(false);
    },
  );
  it.each(['admin', 'super_admin'])('preserves %s media actions', (role) => {
    expect(canDownloadMedia(role)).toBe(true);
    const preventDefault = vi.fn();
    preventMediaSave(canDownloadMedia(role), {
      target: { closest: () => ({}) },
      preventDefault,
    });
    expect(preventDefault).not.toHaveBeenCalled();
  });
  it('blocks save/drag only when the target belongs to media or the video surface', () => {
    const preventDefault = vi.fn();
    const closest = vi.fn().mockReturnValue({});
    preventMediaSave(false, { target: { closest }, preventDefault });
    expect(closest).toHaveBeenCalledWith(protectedMediaSelector);
    expect(preventDefault).toHaveBeenCalledOnce();
  });
  it('leaves text, form fields, links and document download controls unchanged', () => {
    const preventDefault = vi.fn();
    for (const target of [null, {}, { closest: () => null }])
      preventMediaSave(false, { target, preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
  });
  it('preserves other native player options without duplicating nodownload', () => {
    expect(mediaControlsList(false)).toBe('nodownload');
    expect(mediaControlsList(false, 'noremoteplayback nodownload')).toBe(
      'noremoteplayback nodownload',
    );
    expect(mediaControlsList(true)).toBeUndefined();
    expect(mediaControlsList(true, 'noremoteplayback')).toBe('noremoteplayback');
  });
  it.each([false, true])(
    'keeps the same media transport and native playback for allowed=%s',
    (allowed) => {
      const html = renderToStaticMarkup(
        createElement(MediaDownloadAllowed.Provider, {
          value: allowed,
          children: createElement(VideoPlayer, {
            videoRef: createRef<HTMLVideoElement>(),
            title: 'วิดีโอจำลอง',
            transportReady: true,
            src: '/fixture.mp4',
            playsInline: true,
            preload: 'metadata',
          }),
        }),
      );
      expect(html.includes('controlsList="nodownload"')).toBe(!allowed);
      expect(html).toContain('controls=""');
      expect(html).toContain('playsInline=""');
      expect(html).toContain('src="/fixture.mp4"');
    },
  );
  it('starts restricted before any asynchronous account lookup', () => {
    const html = renderToStaticMarkup(createElement(MediaProtection, { children: 'test' }));
    expect(html).toContain('data-media-download="restricted"');
  });
});
