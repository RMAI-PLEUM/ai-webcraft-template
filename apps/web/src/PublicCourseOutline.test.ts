import { describe, expect, it } from 'vitest';

import { playbackGrantPath } from './ProtectedVideo';
import { formatTotalDuration, outlineStats, type PublicOutline } from './PublicCourseOutline';

const outline: PublicOutline = {
  moduleCount: 2,
  lessonCount: 3,
  totalDurationSeconds: 3 * 3600 + 25 * 60,
  modules: [
    {
      id: 'm1',
      title: 'เริ่มตรงนี้',
      lessons: [
        {
          id: 'l1',
          title: 'ทำไมต้องเป็นนายหน้า',
          durationSeconds: 125,
          hasVideo: true,
          freePreview: true,
        },
        {
          id: 'l2',
          title: 'หาทรัพย์แรก',
          durationSeconds: 600,
          hasVideo: true,
          freePreview: false,
        },
      ],
    },
    {
      id: 'm2',
      title: 'ปิดดีล',
      lessons: [
        { id: 'l3', title: 'เจรจา', durationSeconds: 540, hasVideo: false, freePreview: false },
      ],
    },
  ],
};

describe('public course outline', () => {
  it('formats lesson and course durations', () => {
    expect(formatTotalDuration(20)).toBeNull();
    expect(formatTotalDuration(45 * 60)).toBe('45 นาที');
    expect(formatTotalDuration(2 * 3600)).toBe('2 ชม.');
    expect(outlineStats(outline)).toEqual(['2 หมวด', '3 บทเรียน', 'เวลารวม 3 ชม. 25 นาที']);
  });

  it('uses the free-preview playback route only when asked', () => {
    expect(playbackGrantPath('sample', 'l1')).toBe(
      '/api/learning/courses/sample/lessons/l1/video-playback',
    );
    expect(playbackGrantPath('sample', 'l1', null, true)).toBe(
      '/api/learning/courses/sample/preview/l1/video-playback',
    );
  });
});
