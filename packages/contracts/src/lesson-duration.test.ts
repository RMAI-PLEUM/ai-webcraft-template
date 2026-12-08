import { describe, expect, it } from 'vitest';

import { lessonDurationSeconds, type LessonContentBlock } from './index';

const paragraph = (characters: number): LessonContentBlock => ({
  type: 'paragraph',
  text: 'ก'.repeat(characters),
});

describe('lesson duration', () => {
  it('keeps the real length of a lesson video', () => {
    expect(lessonDurationSeconds({ content: [paragraph(5000)], videoSeconds: 24 })).toBe(24);
  });

  it('uses the minutes a teacher set for a lesson without a video', () => {
    expect(lessonDurationSeconds({ content: [paragraph(5000)], estimatedMinutes: 14 })).toBe(840);
    expect(lessonDurationSeconds({ content: [], estimatedMinutes: 14, videoSeconds: 26 })).toBe(26);
  });

  it('estimates a text lesson from its reading time and practice steps', () => {
    // 1,200 characters at 200 a minute is 6 minutes, plus 4 steps at 90 seconds is 12 minutes.
    const content: LessonContentBlock[] = [
      { type: 'heading', level: 2, text: 'ก'.repeat(100) },
      paragraph(1000),
      {
        type: 'list',
        style: 'ordered',
        items: ['ก'.repeat(25), 'ก'.repeat(25), 'ก'.repeat(25), 'ก'.repeat(25)],
      },
      { type: 'image', alt: 'ภาพประกอบ', mediaId: 'm1' },
    ];
    expect(lessonDurationSeconds({ content, summary: '', videoSeconds: null })).toBe(12 * 60);
  });

  it('keeps a text estimate between 3 and 25 whole minutes', () => {
    expect(lessonDurationSeconds({ content: [] })).toBe(3 * 60);
    expect(lessonDurationSeconds({ content: [paragraph(20000)] })).toBe(25 * 60);
    expect(lessonDurationSeconds({ content: [paragraph(1150)] }) % 60).toBe(0);
  });
});
