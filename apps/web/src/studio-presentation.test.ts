import type { LessonContentBlock } from '@lms/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LessonContentEditor, replaceContentBlock } from './LessonContentEditor';

describe('structured lesson editing', () => {
  const content: LessonContentBlock[] = [
    { type: 'heading', level: 3, text: 'Heading' },
    { type: 'paragraph', text: 'Paragraph' },
    { type: 'list', style: 'ordered', items: ['First', 'Second'] },
    { type: 'link', text: 'Resource', url: 'https://example.test/resource' },
  ];
  it('preserves other block structures and link targets when editing one paragraph', () => {
    const next = replaceContentBlock(content, 1, { type: 'paragraph', text: 'Updated' });
    expect(next[1]).toEqual({ type: 'paragraph', text: 'Updated' });
    for (const index of [0, 2, 3]) expect(next[index]).toBe(content[index]);
    expect(content[1]).toEqual({ type: 'paragraph', text: 'Paragraph' });
  });
  it('renders all supported block types and escapes text instead of accepting HTML', () => {
    const html = renderToStaticMarkup(
      createElement(LessonContentEditor, {
        content: [...content, { type: 'paragraph', text: '<script>unsafe()</script>' }],
        onChange: vi.fn(),
      }),
    );
    expect(html).toContain('ระดับหัวข้อ');
    expect(html).toContain('รูปแบบรายการ');
    expect(html).toContain('ที่อยู่ลิงก์');
    expect(html).toContain('https://example.test/resource');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('เลื่อนบล็อก 2 ขึ้น');
  });
});
