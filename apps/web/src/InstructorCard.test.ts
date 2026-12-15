import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { InstructorCard } from './InstructorCard';

const teacher = {
  name: 'ครูตัวอย่าง',
  title: 'ช่างภาพ',
  bio: 'สอนมา 8 ปี',
  portrait: '/brand/me.webp',
};

describe('the instructor card', () => {
  it('shows the photo, name, title and bio from shop.config.json', () => {
    const html = renderToStaticMarkup(createElement(InstructorCard, { instructor: teacher }));
    for (const part of ['/brand/me.webp', 'ครูตัวอย่าง', 'ช่างภาพ', 'สอนมา 8 ปี'])
      expect(html).toContain(part);
  });

  it('leaves out what is empty, and is not there without a name', () => {
    const bare = renderToStaticMarkup(
      createElement(InstructorCard, { instructor: { ...teacher, portrait: '', bio: '' } }),
    );
    expect(bare).not.toContain('<img');
    expect(bare).not.toContain('shop-instructor-bio');
    expect(
      renderToStaticMarkup(
        createElement(InstructorCard, { instructor: { ...teacher, name: ' ' } }),
      ),
    ).toBe('');
  });
});
