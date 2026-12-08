import type { CourseModule, LessonContentBlock } from '@lms/contracts';
import { describe, expect, it } from 'vitest';

import {
  adjacentLessonIds,
  contentPlainText,
  lessonContentSchema,
  structuralShape,
  structureChanged,
} from './model';

function modules(): CourseModule[] {
  return [
    {
      description: '',
      id: 'module-b',
      lessons: [
        {
          content: [],
          id: 'lesson-2',
          moduleId: 'module-b',
          requiredForCompletion: false,
          slug: 'lesson-two',
          sortOrder: 0,
          status: 'PUBLISHED',
          summary: '',
          title: 'Lesson 2',
          videoMediaId: null,
        },
      ],
      sortOrder: 2,
      status: 'PUBLISHED',
      title: 'Second',
    },
    {
      description: '',
      id: 'module-a',
      lessons: [
        {
          content: [],
          id: 'lesson-1',
          moduleId: 'module-a',
          requiredForCompletion: true,
          slug: 'lesson-one',
          sortOrder: 0,
          status: 'PUBLISHED',
          summary: '',
          title: 'Lesson 1',
          videoMediaId: null,
        },
      ],
      sortOrder: 1,
      status: 'PUBLISHED',
      title: 'First',
    },
  ];
}

describe('course model', () => {
  it('accepts only safe structured content and http links', () => {
    expect(
      lessonContentSchema.safeParse([{ text: '<script>alert(1)</script>', type: 'paragraph' }])
        .success,
    ).toBe(true);
    expect(
      lessonContentSchema.safeParse([{ text: 'Bad', type: 'link', url: 'javascript:alert(1)' }])
        .success,
    ).toBe(false);
  });

  it('extracts searchable text without interpreting markup', () => {
    const content: LessonContentBlock[] = [
      { level: 2, text: 'Welcome', type: 'heading' },
      { items: ['One', 'Two'], style: 'ordered', type: 'list' },
      { text: 'Reference', type: 'link', url: 'https://example.com' },
    ];
    expect(contentPlainText(content)).toBe('Welcome\nOne\nTwo\nReference\nhttps://example.com');
  });

  it('stores images as stable private Media IDs, not public URLs or markup', () => {
    const image = {
      type: 'image',
      mediaId: 'c376fb19-8940-4d3b-8bd8-3f17cf93ac49',
      alt: 'LINE support QR',
    };
    expect(lessonContentSchema.safeParse([image]).success).toBe(true);
    expect(
      lessonContentSchema.safeParse([{ ...image, mediaId: 'https://example.com/private.png' }])
        .success,
    ).toBe(false);
    expect(lessonContentSchema.safeParse([{ ...image, alt: '' }]).success).toBe(false);
    expect(contentPlainText([image as LessonContentBlock])).toBe('LINE support QR');
  });

  it('makes ordering, membership, and required flags structural', () => {
    const tree = modules();
    const shape = structuralShape(tree);
    expect(shape[0]?.id).toBe('module-a');
    expect(structureChanged(JSON.stringify(shape), tree)).toBe(false);
    tree[0]!.lessons[0]!.requiredForCompletion = true;
    expect(structureChanged(JSON.stringify(shape), tree)).toBe(true);
  });

  it('computes cross-module previous and next lesson navigation', () => {
    expect(adjacentLessonIds(modules(), 'lesson-1')).toEqual({
      nextLessonId: 'lesson-2',
      previousLessonId: null,
    });
    expect(adjacentLessonIds(modules(), 'lesson-2')).toEqual({
      nextLessonId: null,
      previousLessonId: 'lesson-1',
    });
  });
});
