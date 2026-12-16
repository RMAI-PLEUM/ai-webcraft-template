import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { DemoCheckout, demoCheckoutSlug } from './DemoCheckout';
import { demoRedirect, readOnlyNotice, startDemoSession } from './demo-preview';
import { accountLinkEndsPreview, previewThemeCode } from './shop-layout';

describe('local template preview', () => {
  it('signs in through the local demo route without sending any credential', async () => {
    const fetcher = vi.fn(async () => new Response('{"status":"SIGNED_IN"}', { status: 200 }));
    expect(await startDemoSession(fetcher as unknown as typeof fetch)).toBe(true);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/auth/shop/demo-session');
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', body: '{}' });
    const refused = vi.fn(async () => new Response('{}', { status: 404 }));
    expect(await startDemoSession(refused as unknown as typeof fetch)).toBe(false);
  });

  it('keeps the sample password out of the web app', () => {
    for (const file of ['demo-preview.tsx', 'DemoCheckout.tsx']) {
      const source = readFileSync(`apps/web/src/${file}`, 'utf8');
      expect(source).not.toMatch(/password['"]?\s*:/i);
      expect(source).not.toContain('type="password"');
    }
  });

  it('skips sign-in pages and keeps only safe destinations', () => {
    expect(demoRedirect('/login', '?next=%2Fcourses%2Fvoice-over')).toBe('/courses/voice-over');
    expect(demoRedirect('/login', '?next=https%3A%2F%2Fevil.example')).toBe('/');
    expect(demoRedirect('/login', '?next=%2Fcommunity')).toBe('/community');
    expect(demoRedirect('/login', '?next=%2F%2Fevil.example%2Fcommunity')).toBe('/');
    expect(demoRedirect('/activate', '')).toBe('/');
    expect(demoRedirect('/courses/voice-over', '')).toBeNull();
  });

  it('lets a set-password link end a local template preview instead of going home', () => {
    expect(accountLinkEndsPreview('/activate', false)).toBe(true);
    expect(accountLinkEndsPreview('/reset-password', false)).toBe(true);
    expect(accountLinkEndsPreview('/login', false)).toBe(false);
    expect(accountLinkEndsPreview('/courses/voice-over', false)).toBe(false);
    // The public demo build keeps skipping account pages.
    expect(accountLinkEndsPreview('/activate', true)).toBe(false);
    // Ending the preview clears what the tab remembered, so the gate no longer applies.
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
    expect(previewThemeCode('?theme=F1', storage, true)).toBe('F1');
    expect(previewThemeCode('', storage, true)).toBe('F1');
    storage.removeItem('lms-theme-preview');
    expect(previewThemeCode('', storage, true)).toBeNull();
    const main = readFileSync('apps/web/src/main.tsx', 'utf8');
    expect(main).toMatch(
      /accountLinkEndsPreview\(window\.location\.pathname, __LMS_DEMO__\)\)\s*\{\s*endThemePreview\(\);/,
    );
    expect(main.indexOf('endThemePreview();')).toBeLessThan(main.indexOf('templateTheme()'));
  });

  it('only loads the preview code in dev builds and the separate demo build', () => {
    const app = readFileSync('apps/web/src/App.tsx', 'utf8');
    expect(app).toMatch(/const DemoSessionGate =\s*import\.meta\.env\.DEV \|\| __LMS_DEMO__\s*\?/);
    expect(app).toMatch(/const DemoCheckoutPage =\s*import\.meta\.env\.DEV \|\| __LMS_DEMO__\s*\?/);
    const scripts = JSON.parse(readFileSync('apps/web/package.json', 'utf8')).scripts;
    // The shop's own build has no demo code, and fails if any slips in.
    expect(scripts.build).toContain('vite build && node scripts/assert-no-demo.mjs');
    expect(scripts.build).not.toContain('--mode demo');
    expect(scripts['build:demo']).toContain('vite build --mode demo');
    // The demo flag is on only in demo mode, which builds into its own folder.
    const vite = readFileSync('apps/web/vite.config.ts', 'utf8');
    expect(vite).toContain("__LMS_DEMO__: JSON.stringify(mode === 'demo')");
    expect(vite).toContain("outDir: 'dist-demo'");
  });

  it("explains the demo's refused saves, but not the quiet lesson-progress ones", async () => {
    const refused = () =>
      Response.json(
        { error: { code: 'DEMO_READ_ONLY', message: 'เว็บตัวอย่าง ปิดการบันทึก' } },
        { status: 403 },
      );
    expect(await readOnlyNotice(refused(), '/api/learning/courses/c/lessons/l/complete')).toBe(
      'เว็บตัวอย่าง ปิดการบันทึก',
    );
    expect(
      await readOnlyNotice(refused(), '/api/learning/courses/c/lessons/l/progress/checkpoint'),
    ).toBeNull();
    const forbidden = Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 });
    expect(await readOnlyNotice(forbidden, '/api/community/posts')).toBeNull();
    expect(await readOnlyNotice(new Response('{}'), '/api/community/posts')).toBeNull();
  });
});

describe('simulated checkout page', () => {
  it('reads only plain course slugs from the path', () => {
    expect(demoCheckoutSlug('/demo-checkout/voice-over')).toBe('voice-over');
    expect(demoCheckoutSlug('/demo-checkout/../admin')).toBeNull();
    expect(demoCheckoutSlug('/demo-checkout/')).toBeNull();
  });

  it('labels itself as sample data and accepts no card details', () => {
    const html = renderToStaticMarkup(createElement(DemoCheckout, { slug: 'voice-over' }));
    expect(html).toContain('ข้อมูลตัวอย่าง · ไม่มีการตัดเงินจริง');
    // While loading nothing can be submitted; the ready form is checked in the browser.
    expect(html).not.toContain('<form');
    const source = readFileSync('apps/web/src/DemoCheckout.tsx', 'utf8');
    expect(source).toContain('<fieldset disabled');
    expect(source).not.toMatch(/\sname=|onSubmit|<form/);
    expect(source).toContain('?checkout=success');
    expect(source).toContain('?checkout=cancel');
  });
});
