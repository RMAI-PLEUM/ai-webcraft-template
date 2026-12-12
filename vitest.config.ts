import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

/**
 * Tests run against a fixed sample shop, never against shop.config.json, so a shop that changed its
 * name, template, colours or courses still passes. scripts/shop-config.test.ts checks the real file.
 */
const sampleShop = fileURLToPath(
  new URL('./packages/shop/test/sample-shop.config.json', import.meta.url),
);

export default defineConfig({
  // Tests run the normal (non-demo) build; see apps/web/vite.config.ts.
  define: { __LMS_DEMO__: 'false' },
  resolve: {
    alias: [{ find: /^(?:\.\.\/)+shop\.config\.json$/, replacement: sampleShop }],
  },
  test: {
    coverage: {
      enabled: false,
    },
    include: ['apps/**/*.test.ts', 'packages/**/*.test.ts', 'scripts/**/*.test.ts'],
    reporters: ['default'],
  },
});
