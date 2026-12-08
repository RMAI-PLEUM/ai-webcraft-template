import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./lms-next.css', import.meta.url), 'utf8');

describe('course card hover (LMS Next)', () => {
  it('lifts the card with a spring curve only on fine hover pointers', () => {
    const block = css.slice(css.indexOf('/* Course card hover'));
    expect(block).toContain('@media (hover: hover) and (pointer: fine)');
    expect(block).toContain("html[data-lms-next='true'] .catalog-card:hover {");
    expect(block).toContain('translateY(-8px)');
    expect(block).toContain('cubic-bezier(0.34, 1.56, 0.64, 1)');
  });

  it('is scoped to the new UI and stays still for reduced motion', () => {
    const block = css.slice(css.indexOf('/* Course card hover'));
    expect(block).not.toMatch(/^\.catalog-card/m);
    const reduced = block.slice(block.indexOf('prefers-reduced-motion'));
    expect(reduced).toContain('transform: none');
    expect(reduced).toContain('transition: none');
  });
});
