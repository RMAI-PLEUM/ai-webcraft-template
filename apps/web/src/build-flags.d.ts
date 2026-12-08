/**
 * True only in the public demo build (`vite build --mode demo`, see vite.config.ts). Production
 * builds replace it with false, so the demo's sign-in and checkout code is dropped from the
 * bundle (scripts/assert-no-demo.mjs checks after every production build).
 */
declare const __LMS_DEMO__: boolean;
