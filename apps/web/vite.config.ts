import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { shopDetails } from './shop-page';

// `vite build --mode demo` is the public read-only demo build: the sample-student sign-in,
// `?theme=` previews and the simulated checkout, written to dist-demo so it can never be
// mistaken for the production bundle in dist.
export default defineConfig(({ mode }) => ({
  plugins: [react(), shopDetails()],
  define: { __LMS_DEMO__: JSON.stringify(mode === 'demo') },
  build: mode === 'demo' ? { outDir: 'dist-demo' } : {},
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/health': 'http://127.0.0.1:8787',
    },
  },
}));
