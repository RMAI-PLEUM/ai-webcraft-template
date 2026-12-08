import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ManualGrantControls } from './AccessStudio';
import { ManualGrantAttempt, ManualGrantError, manualGrantErrorMessage } from './manual-grant';

const input = {
  courseId: 'fixture-course',
  expiresAt: null,
  reason: 'Fixture manual access request',
  userId: 'fixture-learner',
};

afterEach(() => vi.unstubAllGlobals());

describe('manual grant explicit UI intent', () => {
  it('guards concurrent events synchronously and uses the normal authenticated endpoint', async () => {
    let resolveResponse!: (response: Response) => void;
    const fetcher = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveResponse = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    const source = vi.fn(() => 'fixture-source-1');
    const attempt = new ManualGrantAttempt(source);
    const first = attempt.submit(input);
    expect(attempt.getPhase()).toBe('pending');
    expect(attempt.startNewIntent()).toBe(false);
    await expect(attempt.submit(input)).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('/api/admin/entitlements/manual', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, sourceId: 'fixture-source-1' }),
      signal: expect.any(AbortSignal),
    });
    resolveResponse(Response.json({ created: true, id: 'fixture-grant-1' }));
    await expect(first).resolves.toEqual({ created: true, id: 'fixture-grant-1' });
    expect(attempt.getPhase()).toBe('succeeded');
    await expect(attempt.submit(input)).resolves.toBeNull();
    expect(source).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('retries the exact original request/source after an uncertain response, not changed fields', async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('fixture response lost'))
      .mockResolvedValueOnce(Response.json({ created: false, id: 'fixture-grant-1' }));
    vi.stubGlobal('fetch', fetcher);
    const source = vi.fn(() => 'fixture-source-1');
    const attempt = new ManualGrantAttempt(source);
    await expect(attempt.submit(input)).rejects.toThrow('MANUAL_GRANT_NOT_CONFIRMED');
    expect(attempt.getPhase()).toBe('failed');
    await expect(
      attempt.submit({ ...input, userId: 'different-learner', reason: 'different' }),
    ).resolves.toEqual({ created: false, id: 'fixture-grant-1' });
    expect(fetcher.mock.calls[1]?.[1]?.body).toBe(fetcher.mock.calls[0]?.[1]?.body);
    expect(source).toHaveBeenCalledTimes(1);
  });

  it('allows another independent grant only after an explicit new intent', async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(() => Response.json({ created: true, id: 'fixture-grant' }));
    vi.stubGlobal('fetch', fetcher);
    const source = vi
      .fn()
      .mockReturnValueOnce('fixture-source-1')
      .mockReturnValueOnce('fixture-source-2');
    const attempt = new ManualGrantAttempt(source);
    await attempt.submit(input);
    expect(attempt.startNewIntent()).toBe(true);
    expect(attempt.getPhase()).toBe('idle');
    await attempt.submit({ ...input, courseId: 'another-course' });
    expect(JSON.parse(fetcher.mock.calls[0]?.[1]?.body).sourceId).toBe('fixture-source-1');
    expect(JSON.parse(fetcher.mock.calls[1]?.[1]?.body)).toEqual({
      ...input,
      courseId: 'another-course',
      sourceId: 'fixture-source-2',
    });
  });

  it.each([401, 403, 429, 500])(
    'does not read an HTTP %s error body or lose its source',
    async (status) => {
      const json = vi.fn();
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status, json })
        .mockResolvedValueOnce(Response.json({ created: true, id: 'fixture-grant' }));
      vi.stubGlobal('fetch', fetcher);
      const attempt = new ManualGrantAttempt(() => 'fixture-source-1');
      await expect(attempt.submit(input)).rejects.toMatchObject({ status });
      expect(json).not.toHaveBeenCalled();
      await attempt.submit(input);
      expect(fetcher.mock.calls[1]?.[1]?.body).toBe(fetcher.mock.calls[0]?.[1]?.body);
    },
  );

  it.each([null, {}, { id: '', created: true }, { id: 'grant', created: 'yes' }])(
    'does not treat malformed success acknowledgement %j as a grant',
    async (body) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)));
      const attempt = new ManualGrantAttempt(() => 'fixture-source-1');
      await expect(attempt.submit(input)).rejects.toThrow('MANUAL_GRANT_NOT_CONFIRMED');
      expect(attempt.getPhase()).toBe('failed');
    },
  );

  it('does not expose server/network details in its error feedback', () => {
    expect(manualGrantErrorMessage(new ManualGrantError(403))).toContain('ยืนยันตัวตนล่าสุด');
    expect(manualGrantErrorMessage(new ManualGrantError(429))).toContain('กรุณารอ');
    expect(manualGrantErrorMessage(new Error('fixture-secret-detail'))).not.toContain(
      'fixture-secret-detail',
    );
  });
});

describe('manual grant feedback', () => {
  it('disables a pending button and announces in-flight work', () => {
    const html = renderToStaticMarkup(
      createElement(ManualGrantControls, {
        phase: 'pending',
        receipt: null,
        onGrant: vi.fn(),
        onNewIntent: vi.fn(),
      }),
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('กำลังเพิ่มสิทธิ์');
    expect(html).not.toContain('เริ่มรายการใหม่');
  });

  it.each([true, false])(
    'keeps a success receipt visible (created=%s) and requires explicit new intent',
    (created) => {
      const html = renderToStaticMarkup(
        createElement(ManualGrantControls, {
          phase: 'succeeded',
          receipt: { created, id: 'fixture-grant' },
          onGrant: vi.fn(),
          onNewIntent: vi.fn(),
        }),
      );
      expect(html).toContain('disabled=""');
      expect(html).toContain('role="status"');
      expect(html).toContain('fixture-grant');
      expect(html).toContain(created ? 'เพิ่ม Manual Grant สำเร็จ' : 'ไม่เพิ่มสิทธิ์ซ้ำ');
      expect(html).toContain('เริ่มรายการใหม่');
    },
  );

  it('distinguishes retrying the same failed request from starting another intent', () => {
    const html = renderToStaticMarkup(
      createElement(ManualGrantControls, {
        phase: 'failed',
        receipt: null,
        onGrant: vi.fn(),
        onNewIntent: vi.fn(),
      }),
    );
    expect(html).not.toContain('disabled=""');
    expect(html).toContain('ลองคำขอเดิมอีกครั้ง');
    expect(html).toContain('โหลด access summary');
    expect(html).toContain('เริ่มรายการใหม่');
  });
});
