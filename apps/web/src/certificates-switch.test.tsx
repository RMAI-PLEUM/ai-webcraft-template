import { describe, expect, it } from 'vitest';

import { learnerSitePage } from './App';

describe('the certificates page', () => {
  it('exists only when the shop turns it on', () => {
    const off = { features: { community: true } };
    const on = { features: { community: true, certificates: true } };
    expect(learnerSitePage('/certificates', off)).toBeNull();
    expect(learnerSitePage('/certificates/photo-in-10', off)).toBeNull();
    expect(learnerSitePage('/certificates', on)).not.toBeNull();
    expect(learnerSitePage('/certificates/photo-in-10', on)).not.toBeNull();
    expect(learnerSitePage('/saved', off)).not.toBeNull();
  });
});
