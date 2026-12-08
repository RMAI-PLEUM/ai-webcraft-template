import { describe, expect, it } from 'vitest';

import { storefrontPayload } from './CourseStorefrontPanel';

describe('course storefront admin form', () => {
  it('turns blank fields into null and numbers into whole shop-currency units', () => {
    expect(
      storefrontPayload({
        category: '  ',
        badge: ' ราคาเปิดตัว ',
        price: '990',
        compareAtPrice: '',
        comingSoon: false,
      }),
    ).toEqual({
      category: null,
      badge: 'ราคาเปิดตัว',
      price: 990,
      compareAtPrice: null,
      comingSoon: false,
    });
  });
});
