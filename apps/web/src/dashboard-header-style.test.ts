import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./lms-next.css', import.meta.url), 'utf8');

describe('shared Dashboard header button', () => {
  it('resets the native button border outside the admin wrapper', () => {
    const rule = css.match(
      /html\[data-lms-next='true'\] \.learner-header \.next-admin-dashboard-nav \{([^}]+)\}/,
    )?.[1];
    expect(rule).toBeDefined();
    expect(rule).toContain('border: 0;');
    expect(rule).toContain('background-color: transparent;');
    expect(rule).toContain('font-family: inherit;');
    expect(rule).toContain('cursor: pointer;');
  });

  it('keeps an explicit keyboard-only focus indicator', () => {
    expect(css).toMatch(
      /\.next-admin-dashboard-nav:focus-visible,[^{]+\{\s*outline: 2px solid var\(--next-ink\);\s*outline-offset: 3px;/,
    );
  });
});
