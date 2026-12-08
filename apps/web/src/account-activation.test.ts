import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadActivationProfile } from './account-activation';

afterEach(() => vi.unstubAllGlobals());

describe('activation profile transport', () => {
  it('uses same-origin no-store POST and accepts a verified profile response', async () => {
    const fetcher = vi.fn(async () =>
      Response.json({
        recovered: true,
        profile: {
          avatar: null,
          bio: 'Saved bio',
          displayName: 'Saved Name',
          firstName: 'Saved',
          lastName: 'Name',
        },
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    await expect(loadActivationProfile('t'.repeat(32))).resolves.toMatchObject({
      recovered: true,
      profile: { displayName: 'Saved Name' },
    });
    expect(fetcher).toHaveBeenCalledWith(
      '/api/account/activation/profile',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({ token: 't'.repeat(32) }),
      }),
    );
  });
  it('rejects failed and malformed responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 400 })),
    );
    await expect(loadActivationProfile('x'.repeat(32))).rejects.toThrow();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ recovered: true })),
    );
    await expect(loadActivationProfile('x'.repeat(32))).rejects.toThrow();
  });
});
