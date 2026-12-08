import { describe, expect, it } from 'vitest';

import { emptyCoursePageContent, parseCoursePageContent } from './course-page-content';

describe('course page content', () => {
  it('starts a new course with empty sections', () => {
    expect(emptyCoursePageContent()).toEqual({ benefits: [], audience: [], notFor: [], faq: [] });
  });

  it('accepts complete sections without inventing values', () => {
    const content = {
      benefits: [{ id: 'benefit-1', title: 'ตัวอย่างหัวข้อ', description: 'ตัวอย่างรายละเอียด' }],
      audience: ['ผู้เริ่มต้น'],
      notFor: [],
      faq: [{ id: 'faq-1', question: 'เรียนได้ไหม?', answer: 'เรียนได้' }],
    };
    expect(parseCoursePageContent(content)).toEqual(content);
  });

  it('rejects malformed saved sections instead of rendering partial content', () => {
    expect(parseCoursePageContent({ benefits: [], audience: [], notFor: [] })).toBeNull();
    expect(
      parseCoursePageContent({
        benefits: [{ id: 'x', title: 'หัวข้อ' }],
        audience: [],
        notFor: [],
        faq: [],
      }),
    ).toBeNull();
  });
});
