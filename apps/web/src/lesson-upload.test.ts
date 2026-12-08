import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_DELIVERY_BYTES,
  PART_SIZE,
  createVideoUploadReceipt,
  reconcileVideoUploadReceipt,
  putUploadBytes,
  uploadApi,
  uploadPercent,
  uploadVideoObject,
  validateVideoFile,
} from './lesson-upload';

afterEach(() => vi.unstubAllGlobals());

function fakeTransport(fail = false) {
  const requests: Array<{
    method: string;
    url: string;
    headers: Record<string, string>;
    body: Blob;
    credentials: boolean;
    abort: () => void;
  }> = [];
  class FakeXHR {
    status = fail ? 503 : 200;
    withCredentials = true;
    upload: { onprogress: ((event: { loaded: number }) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    method = '';
    url = '';
    headers: Record<string, string> = {};
    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }
    getResponseHeader() {
      return '"part-etag"';
    }
    abort() {
      this.onabort?.();
    }
    send(body: Blob) {
      requests.push({
        method: this.method,
        url: this.url,
        headers: this.headers,
        body,
        credentials: this.withCredentials,
        abort: () => this.abort(),
      });
      this.upload.onprogress?.({ loaded: body.size });
      queueMicrotask(() => this.onload?.());
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXHR);
  return requests;
}

describe('inline upload guards and transport', () => {
  it('honors Next server-selected multipart for delivery with bounded same-origin chunks', async () => {
    const requests = fakeTransport();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          uploadSessionId: 'next-fixture',
          uploadType: 'MULTIPART',
          contentType: 'video/mp4',
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          url: '/api/admin/media/uploads/next-fixture/bytes/1',
          contentType: 'video/mp4',
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          url: '/api/admin/media/uploads/next-fixture/bytes/2',
          contentType: 'video/mp4',
        }),
      )
      .mockResolvedValueOnce(Response.json({ completed: true }));
    vi.stubGlobal('fetch', fetcher);
    await uploadVideoObject(
      { id: 'delivery', purpose: 'DELIVERY', contentType: 'video/mp4' },
      new File([new Uint8Array(PART_SIZE + 2)], 'fixture.mp4', { type: 'video/mp4' }),
      {},
      new AbortController().signal,
      vi.fn(),
    );
    expect(requests.map((r) => r.body.size)).toEqual([PART_SIZE, 2]);
    expect(
      requests.every((r) => r.url.startsWith('/api/admin/media/uploads/next-fixture/bytes/')),
    ).toBe(true);
    expect(JSON.parse(fetcher.mock.calls[3]![1].body).parts).toEqual([
      { partNumber: 1, etag: 'part-etag', sizeBytes: PART_SIZE },
      { partNumber: 2, etag: 'part-etag', sizeBytes: 2 },
    ]);
  });
  it('retries failed immutable keys with a fresh version under the same Media', async () => {
    const previous = {
      mediaId: 'media',
      versionId: 'old-version',
      objects: [{ id: 'failed-master', purpose: 'MASTER' as const, contentType: 'video/mp4' }],
    };
    const replacement = {
      mediaId: 'media',
      versionId: 'new-version',
      objects: [
        { id: 'new-master', purpose: 'MASTER', contentType: 'video/mp4' },
        { id: 'new-delivery', purpose: 'DELIVERY', contentType: 'video/mp4' },
      ],
    };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ versions: [{ id: 'old-version', objects: [{ status: 'FAILED' }] }] }),
      )
      .mockResolvedValueOnce(Response.json(replacement));
    vi.stubGlobal('fetch', fetcher);
    const ambiguous = vi.fn();
    expect(await reconcileVideoUploadReceipt(previous, ambiguous)).toEqual({
      receipt: replacement,
      completedObjectIds: [],
    });
    expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
      '/api/admin/media/media',
      '/api/admin/media/media/versions',
    ]);
    expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({
      contentType: 'video/mp4',
      resumeCompatible: false,
    });
    expect(ambiguous).not.toHaveBeenCalled();
  });
  it('keeps durable completed objects on a recoverable retry without creating a version', async () => {
    const receipt = { mediaId: 'media', versionId: 'version', objects: [] };
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        versions: [
          {
            id: 'version',
            objects: [
              { id: 'master', status: 'READY' },
              { id: 'delivery', status: 'UPLOADING' },
            ],
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    expect(await reconcileVideoUploadReceipt(receipt, vi.fn())).toEqual({
      receipt,
      completedObjectIds: ['master'],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each(['network', 'server', 'invalid-receipt'])(
    '%s creation ambiguity blocks blind retry',
    async (failure) => {
      const fetcher = vi.fn();
      if (failure === 'network') fetcher.mockRejectedValue(new Error('Lost response'));
      else if (failure === 'server') fetcher.mockResolvedValue(Response.json({}, { status: 500 }));
      else
        fetcher.mockResolvedValue(
          Response.json({ mediaId: 'other', versionId: 'version', objects: [] }),
        );
      vi.stubGlobal('fetch', fetcher);
      const ambiguous = vi.fn();
      await expect(createVideoUploadReceipt({ mediaId: 'media' }, ambiguous)).rejects.toThrow();
      expect(ambiguous).toHaveBeenCalledWith(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects a missing previous version without creating another Media/version', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ versions: [] }));
    vi.stubGlobal('fetch', fetcher);
    await expect(
      reconcileVideoUploadReceipt({ mediaId: 'media', versionId: 'missing', objects: [] }, vi.fn()),
    ).rejects.toThrow('Media Library');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects missing bytes, non-MP4 and unsupported oversized delivery before upload', () => {
    expect(() => validateVideoFile(new File([], 'empty.mp4', { type: 'video/mp4' }))).toThrow();
    expect(() =>
      validateVideoFile(new File(['bytes'], 'sample.mov', { type: 'video/quicktime' })),
    ).toThrow();
    expect(() =>
      validateVideoFile({ size: MAX_DELIVERY_BYTES + 1, type: 'video/mp4' } as File),
    ).toThrow('5 GiB');
  });
  it.each([
    [0, 100, 0],
    [50, 100, 50],
    [101, 100, 100],
    [-10, 100, 0],
    [1, 0, 0],
  ])('bounds progress for %s/%s', (bytes, total, expected) =>
    expect(uploadPercent(bytes, total)).toBe(expected),
  );
  it('uses the existing same-origin authenticated API without exposing response internals', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetcher);
    await uploadApi('/api/admin/media', { method: 'POST', body: '{}' });
    expect(fetcher).toHaveBeenCalledWith(
      '/api/admin/media',
      expect.objectContaining({
        credentials: 'same-origin',
        headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
      }),
    );
  });
  it('sends provider bytes as PUT without browser credentials and reports true byte progress', async () => {
    const requests = fakeTransport();
    const progress = vi.fn();
    const body = new Blob(['payload']);
    const etag = await putUploadBytes(
      'https://fixture.example.test/signed',
      body,
      'video/mp4',
      new AbortController().signal,
      progress,
    );
    expect(requests[0]).toMatchObject({
      method: 'PUT',
      credentials: false,
      headers: { 'Content-Type': 'video/mp4' },
      body,
    });
    expect(progress).toHaveBeenCalledWith(body.size);
    expect(etag).toBe('"part-etag"');
    expect(JSON.stringify(requests[0]?.headers)).not.toMatch(/authorization|cookie|secret/i);
  });
  it('rejects a cancelled upload before creating any transport', async () => {
    const requests = fakeTransport();
    const controller = new AbortController();
    controller.abort();
    expect(() =>
      putUploadBytes(
        'https://fixture.example.test/signed',
        new Blob(['x']),
        'video/mp4',
        controller.signal,
        vi.fn(),
      ),
    ).toThrow();
    expect(requests).toHaveLength(0);
  });
  it('uses bounded Master parts and finalizes normalized provider receipts', async () => {
    const requests = fakeTransport();
    const fetcher = vi
      .fn()
      .mockImplementation(async (path: string) =>
        Response.json(
          path.endsWith('/uploads')
            ? { uploadSessionId: 'session', contentType: 'video/mp4' }
            : path.endsWith('/parts')
              ? { url: 'https://fixture.example.test/signed', contentType: 'video/mp4' }
              : { completed: true },
        ),
      );
    vi.stubGlobal('fetch', fetcher);
    const file = new File([new Uint8Array(PART_SIZE + 1)], 'sample.mp4', { type: 'video/mp4' });
    await uploadVideoObject(
      { id: 'object', purpose: 'MASTER', contentType: 'video/mp4' },
      file,
      {},
      new AbortController().signal,
      vi.fn(),
    );
    expect(requests.map((item) => item.body.size)).toEqual([PART_SIZE, 1]);
    const completion = fetcher.mock.calls.find((call) => String(call[0]).endsWith('/complete'));
    expect(JSON.parse(completion![1].body).parts).toEqual([
      { etag: 'part-etag', partNumber: 1, sizeBytes: PART_SIZE },
      { etag: 'part-etag', partNumber: 2, sizeBytes: 1 },
    ]);
    expect(fetcher.mock.calls.some((call) => String(call[0]).endsWith('/abort'))).toBe(false);
  });
  it('aborts the exact upload session after a provider failure rather than creating Media again', async () => {
    fakeTransport(true);
    const fetcher = vi.fn().mockImplementation(async (path: string) =>
      Response.json(
        path.endsWith('/uploads')
          ? {
              uploadSessionId: 'session',
              url: 'https://fixture.example.test/signed',
              contentType: 'video/mp4',
            }
          : { aborted: true },
      ),
    );
    vi.stubGlobal('fetch', fetcher);
    await expect(
      uploadVideoObject(
        { id: 'object', purpose: 'DELIVERY', contentType: 'video/mp4' },
        new File(['bytes'], 'sample.mp4', { type: 'video/mp4' }),
        {},
        new AbortController().signal,
        vi.fn(),
      ),
    ).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledWith(
      '/api/admin/media/uploads/session/abort',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetcher.mock.calls.some((call) => call[0] === '/api/admin/media')).toBe(false);
  });
});
