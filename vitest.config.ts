import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Tests run the normal (non-demo) build; see apps/web/vite.config.ts.
  define: { __LMS_DEMO__: 'false' },
  test: {
    coverage: {
      enabled: false,
    },
    include: ['apps/**/*.test.ts', 'packages/**/*.test.ts', 'scripts/**/*.test.ts'],
    reporters: ['default'],
  },
});
