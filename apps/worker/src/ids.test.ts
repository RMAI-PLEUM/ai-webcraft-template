import { describe, expect, it } from 'vitest';

import { recordIdSchema } from './ids';

describe('record IDs', () => {
  it.each([
    '6f1c2b8e-5d4a-4c3b-9a2e-1f0e9d8c7b6a', // made in the admin pages
    'c-voice', // sample course
    'c-voice-m1', // sample section
    'c-voice-l12', // sample lesson
    '6f1c2b8e-5d4a-5c3b-9a2e-1f0e9d8c7b6a-v1', // sample clip version
  ])('accepts %s', (id) => {
    expect(recordIdSchema.safeParse(id).success).toBe(true);
  });

  it.each(['', '-c', '../c-voice', 'c voice', "c-voice' OR 1=1", 'คอร์ส', 'a'.repeat(121)])(
    'rejects %j',
    (id) => {
      expect(recordIdSchema.safeParse(id).success).toBe(false);
    },
  );
});
