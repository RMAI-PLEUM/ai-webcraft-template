import type { LessonContentBlock } from '@lms/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  LessonContent,
  courseFilePath,
  splitLessonParagraphs,
  youtubeVideoId,
} from './LessonContent';

function render(blocks: LessonContentBlock[], previewMode = false) {
  return renderToStaticMarkup(
    createElement(LessonContent, {
      blocks,
      courseSlug: 'course / one',
      lessonId: 'lesson / one',
      previewMode,
    }),
  );
}

describe('course file buttons inside a lesson', () => {
  const shop = 'https://shop.example';
  const path = '/api/learning/courses/photo/resources/file-1/download';

  it('recognises a file of this shop and nothing else', () => {
    expect(courseFilePath(`${shop}${path}`, shop)).toBe(path);
    expect(courseFilePath(`https://other.example${path}`, shop)).toBeNull();
    expect(courseFilePath(`${shop}/api/learning/courses/photo/resources`, shop)).toBeNull();
    expect(courseFilePath('http://[', shop)).toBeNull();
  });
});

describe('author paragraph boundaries', () => {
  it('separates blank-line paragraphs without rewriting Thai wording', () => {
    const text = 'ก่อนที่เราจะเริ่ม\n\nการหาทรัพย์\n\nรู้แล้ว แต่ยังไม่กล้าทำ';
    expect(splitLessonParagraphs(text)).toEqual([
      'ก่อนที่เราจะเริ่ม',
      'การหาทรัพย์',
      'รู้แล้ว แต่ยังไม่กล้าทำ',
    ]);
    expect(splitLessonParagraphs(text).join('\n\n')).toBe(text);
    const html = render([{ type: 'paragraph', text }]);
    expect(html).toContain(
      '<p>ก่อนที่เราจะเริ่ม</p><p>การหาทรัพย์</p><p>รู้แล้ว แต่ยังไม่กล้าทำ</p>',
    );
  });

  it('keeps single hard breaks and author spaces inside paragraphs', () => {
    const text = 'บรรทัดแรก\nบรรทัดถัดไป  เดิม';
    expect(splitLessonParagraphs(text)).toEqual([text]);
    expect(render([{ type: 'paragraph', text }])).toContain(`<p>${text}</p>`);
  });

  it('accepts Windows blank lines and whitespace-only separator lines', () => {
    expect(splitLessonParagraphs('หนึ่ง\r\n \t\r\nสอง')).toEqual(['หนึ่ง', 'สอง']);
  });

  it('does not trim leading/trailing content or turn empty author text into new wording', () => {
    expect(splitLessonParagraphs('  หนึ่ง\n\nสอง  ')).toEqual(['  หนึ่ง', 'สอง  ']);
    expect(splitLessonParagraphs('')).toEqual(['']);
    expect(splitLessonParagraphs('หนึ่ง\n\n\nสอง')).toEqual(['หนึ่ง', '\nสอง']);
  });

  it('keeps headings semantic, ordered, and escapes author text rather than accepting HTML', () => {
    const html = render([
      { type: 'heading', level: 2, text: '1) เริ่มได้' },
      { type: 'paragraph', text: '<script>ไม่ใช่ HTML</script>\n\nบรรทัดสอง' },
      { type: 'heading', level: 3, text: 'ต่อไป' },
    ]);
    expect(html).toContain('<h2>1) เริ่มได้</h2>');
    expect(html).toContain('&lt;script&gt;ไม่ใช่ HTML&lt;/script&gt;');
    expect(html).toContain('<h3>ต่อไป</h3>');
    expect(html).not.toContain('<script>');
  });
});

describe('resource/link and private image preservation', () => {
  const link: LessonContentBlock = {
    type: 'link',
    text: 'https://example.com/',
    url: 'https://example.com/',
  };

  it('preserves a colon label and renders its following link as a standalone labelled action', () => {
    const html = render([{ type: 'paragraph', text: 'ย่อหน้าก่อน\n\nLiving insider :' }, link]);
    expect(html).toContain('<p>ย่อหน้าก่อน</p><p>Living insider :</p>');
    expect(html).toContain('class="lesson-resource-button"');
    expect(html).toContain('href="https://example.com/" rel="noreferrer" target="_blank"');
    expect(html.match(/<a /g)).toHaveLength(1);
  });

  it('does not merge ordinary prose with a standalone resource or cross a heading', () => {
    const html = render([{ type: 'paragraph', text: 'ดาวน์โหลดได้ที่นี่' }, link]);
    expect(html).toContain('<p>ดาวน์โหลดได้ที่นี่</p></div><div class="lesson-resource-action"><a');
    expect(
      render([
        { type: 'paragraph', text: 'หมายเหตุ :' },
        { type: 'heading', level: 2, text: 'ไฟล์' },
        link,
      ]),
    ).toContain('<h2>ไฟล์</h2><div class="lesson-resource-action"><a');
  });

  it('does not erase an explicit trailing hard break after a colon', () => {
    expect(render([{ type: 'paragraph', text: 'เว็บไซต์ :\n' }, link])).toContain(
      '</p></div><div class="lesson-resource-action"><a',
    );
  });

  it('preserves list ordering, repeated items and hard breaks', () => {
    expect(
      render([{ type: 'list', style: 'ordered', items: ['หนึ่ง\nต่อ', 'สอง', 'สอง'] }]),
    ).toContain('<ol><li>หนึ่ง\nต่อ</li><li>สอง</li><li>สอง</li></ol>');
  });

  it('retains server-authorized learner image paths and normal Owner preview paths', () => {
    const image: LessonContentBlock = { type: 'image', mediaId: 'media / one', alt: 'ภาพเดิม' };
    expect(render([image])).toContain(
      '/api/learning/courses/course%20%2F%20one/lessons/lesson%20%2F%20one/images/media%20%2F%20one',
    );
    expect(render([image], true)).toContain('/api/admin/media/media%20%2F%20one/image-preview');
    expect(render([image])).toContain('alt="ภาพเดิม" loading="lazy"');
  });
});

describe('embedded YouTube player', () => {
  const link: LessonContentBlock = {
    type: 'link',
    text: 'ดูคลิปเต็ม',
    url: 'https://youtu.be/PamZJq4DYq4?si=share',
  };
  const context = { courseSlug: '', lessonId: 'embed', previewMode: false };

  it('accepts only YouTube video links', () => {
    expect(youtubeVideoId('https://youtu.be/PamZJq4DYq4?si=share')).toBe('PamZJq4DYq4');
    expect(youtubeVideoId('https://www.youtube.com/watch?v=PamZJq4DYq4')).toBe('PamZJq4DYq4');
    expect(youtubeVideoId('https://m.youtube.com/embed/PamZJq4DYq4')).toBe('PamZJq4DYq4');
    expect(youtubeVideoId('https://youtube.com.evil.example/watch?v=PamZJq4DYq4')).toBeNull();
    expect(youtubeVideoId('http://youtu.be/PamZJq4DYq4')).toBeNull();
    expect(youtubeVideoId('https://youtu.be/a"onload=1')).toBeNull();
    expect(youtubeVideoId('not a url')).toBeNull();
  });

  it('plays inline when embedding and stays a resource button in lessons', () => {
    const embedded = renderToStaticMarkup(
      createElement(LessonContent, { ...context, blocks: [link], embedYouTube: true }),
    );
    expect(embedded).toContain('src="https://www.youtube.com/embed/PamZJq4DYq4"');
    expect(embedded).not.toContain('si=share');
    expect(render([link])).not.toContain('<iframe');
    expect(render([link])).toContain('lesson-resource-button');
  });

  it('keeps other embedded links as buttons', () => {
    const embedded = renderToStaticMarkup(
      createElement(LessonContent, {
        ...context,
        blocks: [{ type: 'link', text: 'อ่านต่อ', url: 'https://example.com/a' }],
        embedYouTube: true,
      }),
    );
    expect(embedded).not.toContain('<iframe');
  });
});
