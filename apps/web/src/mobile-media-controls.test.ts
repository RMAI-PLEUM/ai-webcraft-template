import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { shop } from '@lms/shop';
import { MediaLibrary } from './MediaLibrary';

const source = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');

describe('mobile media presentation', () => {
  it('uses the shared brand, theme control and translated media controls', () => {
    const html = renderToStaticMarkup(createElement(MediaLibrary, { onBack: () => undefined }));
    expect(html).toContain('shop-brand');
    expect(html).toContain(shop.shopName);
    expect(html).toContain('คลังสื่อ');
    expect(html).toContain('กลับหน้าจัดการ');
    expect(html).toContain('เปลี่ยนเป็นโหมดมืด');
    expect(html).not.toContain('class="brand-mark');
    expect(html).not.toContain('Phase 5B');
  });

  it('styles both reload actions without changing their reload handler', () => {
    const tsx = source('./LmsNextAdminEditor.tsx');
    for (const label of ['ลองใหม่', 'โหลดคลังรูปใหม่']) {
      expect(tsx).toMatch(
        new RegExp(
          '<button\\s+className="secondary-button"\\s+type="button"\\s+onClick=\\{\\(\\) => setMediaReload\\(\\(n\\) => n \\+ 1\\)\\}\\s*>\\s*' +
            label,
        ),
      );
    }
  });

  it('preserves the filter enum and upload/activation safety checks', () => {
    const tsx = source('./MediaLibrary.tsx');
    expect(tsx).toContain('onClick={() => setFilter(value)}');
    expect(tsx).toContain('`?status=${filter}`');
    expect(tsx).toContain("typedConfirmation !== 'ACTIVATE MEDIA VERSION'");
    expect(tsx).toContain('activationReason.trim().length < 10');
    expect(tsx).toContain('disabled={busy} onClick={() => void createOrReplace()}');
  });

  it('reflows media rows and long filenames, with theme and keyboard support', () => {
    const css = source('./media-library.css');
    expect(css).toContain('minmax(72px, 0.4fr) minmax(0, 1fr)');
    expect(css).toContain('overflow-wrap: anywhere');
    expect(css).toContain('white-space: normal');
    expect(css).toContain('font-size: 16px');
    expect(css).toContain('button:focus-visible');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain('--ink: var(--next-ink');
  });
});
