import { describe, expect, it } from 'vitest';

import { playbackTtlSeconds } from './domain-routes';

describe('clip link lifetime', () => {
  it('lasts 30 minutes unless the shop sets a shorter time for a test', () => {
    expect(playbackTtlSeconds({})).toBe(1_800);
    expect(playbackTtlSeconds({ PLAYBACK_URL_TTL_SECONDS: '60' })).toBe(60);
    expect(playbackTtlSeconds({ PLAYBACK_URL_TTL_SECONDS: '30' })).toBe(30);
  });

  it.each(['29', '1801', '90.5', 'soon'])('refuses %s seconds', (value) => {
    expect(() => playbackTtlSeconds({ PLAYBACK_URL_TTL_SECONDS: value })).toThrow(
      'Playback URL lifetime is invalid',
    );
  });
});
