import { describe, expect, it } from 'vitest';

import { multipartPartCount, normalizeMultipartEtag } from './MediaLibrary';

describe('Media Library upload helpers', () => {
  it('uses bounded 8 MiB multipart chunks', () => {
    expect(multipartPartCount(8 * 1024 * 1024)).toBe(1);
    expect(multipartPartCount(8 * 1024 * 1024 + 1)).toBe(2);
    expect(multipartPartCount(28_171_140)).toBe(4);
  });

  it('normalizes provider ETags before finalization', () => {
    expect(normalizeMultipartEtag('"part-etag"')).toBe('part-etag');
    expect(normalizeMultipartEtag('part-etag')).toBe('part-etag');
  });
});
