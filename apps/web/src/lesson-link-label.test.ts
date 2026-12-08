import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { lessonLinkLabel } from './lesson-link-label';
import { LessonContent } from './LessonContent';

describe('resource action labels', () => {
  it('does not label an adjacent document Database just because the lesson discusses Database', () => {
    expect(
      lessonLinkLabel(
        { type: 'link', url: 'https://docs.google.com/document/d/example/edit', text: '' },
        'สัญญาเช่าห้องชุด',
        'Database',
      ),
    ).toBe('กดเพื่อโหลดสัญญาเช่าห้องชุด');
  });
  it.each([
    [
      'https://docs.google.com/spreadsheets/d/example/edit?usp=sharing',
      'Link sheet database จะอยู่ข้างล่าง',
      'วิธีสร้าง Database และการกรอกข้อมูล',
      'กดเพื่อโหลด Database',
    ],
    [
      'https://docs.google.com/spreadsheets/d/example/edit',
      'เครื่องมือภาษี Duplicate ได้',
      'เครื่องมือคำนวนภาษี',
      'กดเพื่อโหลดเครื่องมือคำนวณภาษี',
    ],
    [
      'https://docs.google.com/spreadsheets/d/example/edit',
      'Customer Relation Management',
      'การเก็บข้อมูลลูกค้า และ CRM ที่ผมใช้',
      'กดเพื่อโหลด CRM',
    ],
    [
      'https://docs.google.com/spreadsheets/d/example/edit',
      'Linsting Generator จะอยู่ใน sheet ที่แผ่นที่ 2',
      'ตัวอย่างและเครื่องมือที่ผมใช้ทำประกาศ',
      'กดเพื่อโหลด Listing Generator',
    ],
    [
      'https://docs.google.com/document/d/example/edit',
      'ย่อหน้าคำอธิบาย\n\nใบจองห้องชุด',
      'เอกสาร',
      'กดเพื่อโหลดใบจองห้องชุด',
    ],
    [
      'https://docs.google.com/document/d/example/edit',
      'สัญญาเช่าห้องชุด',
      'เอกสาร',
      'กดเพื่อโหลดสัญญาเช่าห้องชุด',
    ],
    [
      'https://docs.google.com/document/d/example/edit',
      'หนังสือแจ้งยุติสัญญาเช่าห้องชุด',
      'เอกสาร',
      'กดเพื่อโหลดหนังสือแจ้งยุติสัญญาเช่าห้องชุด',
    ],
    [
      'https://docs.google.com/document/d/example/edit',
      'สัญญา Co - Agent',
      'เอกสาร',
      'กดเพื่อโหลดสัญญา Co - Agent',
    ],
    ['https://line.me/ti/p/example', '', 'Support', 'เพิ่มเพื่อน LINE เพื่อรับ Support'],
    ['https://www.livinginsider.com/', 'Living insider :', '', 'เปิดเว็บไซต์ Living Insider'],
    ['https://propertyhub.in.th/', 'Property Hub :', '', 'เปิดเว็บไซต์ PropertyHub'],
  ])('labels %s from the existing lesson context', (url, before, title, expected) => {
    expect(lessonLinkLabel({ type: 'link', url, text: url }, before, title)).toBe(expected);
  });
  it('preserves meaningful authored labels rather than replacing them', () => {
    expect(
      lessonLinkLabel(
        { type: 'link', url: 'https://example.com', text: 'รับ Checklist ของคุณ' },
        '',
        '',
      ),
    ).toBe('รับ Checklist ของคุณ');
  });
  it('uses a safe generic label for unknown resources without guessing a filename', () => {
    expect(
      lessonLinkLabel({ type: 'link', url: 'https://example.com/a.pdf?x=1', text: '' }, '', ''),
    ).toBe('กดเพื่อโหลดไฟล์ประกอบบทเรียน');
    expect(lessonLinkLabel({ type: 'link', url: 'invalid', text: '' }, '', '')).toBe(
      'เปิดลิงก์ประกอบบทเรียน',
    );
    expect(lessonLinkLabel({ type: 'link', url: 'https://example.com/', text: '' }, '', '')).toBe(
      'เปิดเว็บไซต์ example.com',
    );
  });
  it('retains the exact destination, safe new-tab semantics, wording and every repeated action', () => {
    const url = 'https://docs.google.com/spreadsheets/d/example/edit?usp=sharing';
    const html = renderToStaticMarkup(
      createElement(LessonContent, {
        courseSlug: 'example',
        lessonId: 'example',
        previewMode: false,
        lessonTitle: 'Database',
        blocks: [
          { type: 'paragraph', text: 'ข้อความเดิม\n\nLink sheet database' },
          { type: 'link', text: url, url },
          { type: 'link', text: url, url },
        ],
      }),
    );
    expect(html).toContain('<p>ข้อความเดิม</p><p>Link sheet database</p>');
    expect(html.match(/class="lesson-resource-button"/g)).toHaveLength(2);
    expect(html.match(/กดเพื่อโหลด Database/g)).toHaveLength(2);
    expect(
      html.match(/href="https:\/\/docs.google.com\/spreadsheets\/d\/example\/edit\?usp=sharing"/g),
    ).toHaveLength(2);
    expect(html).toContain('rel="noreferrer" target="_blank"');
    expect(html).not.toContain('download=');
    expect(html).not.toContain('role="button"'); // Navigation retains real link semantics.
    expect(html).not.toContain(`>${url}</a>`);
  });
});
