import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RecentAuthForm, RecentAuthPanel } from './RecentAuthPanel';
import { verifyRecentAuthentication } from './recent-auth';

afterEach(() => vi.unstubAllGlobals());

describe('normal privileged-action recent authentication', () => {
  it('uses the existing cookie-owned endpoint without retrying a privileged action', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ authenticatedAt: '2026-09-28T05:00:00.000Z' }));
    vi.stubGlobal('fetch', fetcher);
    await expect(
      verifyRecentAuthentication('fixture-password', ' 012345 '),
    ).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('/api/account/recent-auth', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'fixture-password', totpCode: '012345' }),
      signal: expect.any(AbortSignal),
    });
  });

  it('preserves the existing admin password-only recent-auth policy', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ authenticatedAt: '2026-09-28T05:00:00.000Z' }));
    vi.stubGlobal('fetch', fetcher);
    await verifyRecentAuthentication('fixture-password');
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ password: 'fixture-password' }));
  });

  it.each([401, 403, 429, 500])(
    'rejects HTTP %s without reading credential-bearing error bodies',
    async (status) => {
      const json = vi.fn();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status, json }));
      await expect(verifyRecentAuthentication('fixture-password', '012345')).rejects.toThrow(
        'RECENT_AUTH_REJECTED',
      );
      expect(json).not.toHaveBeenCalled();
    },
  );

  it.each([null, {}, { authenticatedAt: 'invalid' }, { authenticatedAt: 123 }])(
    'does not accept malformed verification acknowledgements',
    async (body) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)));
      await expect(verifyRecentAuthentication('fixture-password')).rejects.toThrow(
        'RECENT_AUTH_RESPONSE_INVALID',
      );
    },
  );

  it('does not accept a non-JSON success page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('<html>not authentication</html>')),
    );
    await expect(verifyRecentAuthentication('fixture-password')).rejects.toThrow(
      'RECENT_AUTH_RESPONSE_INVALID',
    );
  });

  it.each(['admin', 'super_admin'] as const)(
    'renders accessible current-password authentication for %s',
    (role) => {
      const html = renderToStaticMarkup(
        createElement(RecentAuthForm, { role, onVerified: vi.fn() }),
      );
      expect(html).toContain('type="password"');
      expect(html).toContain('autoComplete="current-password"');
      expect(html).toContain('for="recent-auth-password"');
      expect(html.includes('for="recent-auth-code"')).toBe(role === 'super_admin');
      if (role === 'super_admin') {
        expect(html).toContain('type="text"');
        expect(html).toContain('inputMode="numeric"');
        expect(html).toContain('autoComplete="one-time-code"');
        expect(html).toContain('pattern="[0-9]{6}"');
      }
      expect(html).toContain('ต้องกดรายการที่ต้องการอีกครั้งด้วยตัวเอง');
    },
  );

  it('does not render privileged credentials before loading the server self-view', () => {
    const html = renderToStaticMarkup(createElement(RecentAuthPanel, { onVerified: vi.fn() }));
    expect(html).toContain('role="status"');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('totpCode');
  });
});
