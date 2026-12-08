import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const admin = read('./lms-next-admin.css');
const shared = read('./lms-next.css');

describe('control consistency', () => {
  it('constrains the course cover to its grid track when a tall summary stretches the row', () => {
    const cover = shared.match(/\.next-overview-cover \{([^}]+)\}/)?.[1];
    expect(cover).toContain('width: 100%;');
    expect(cover).toContain('min-width: 0;');
    expect(cover).toContain('aspect-ratio: 16 / 9;');
  });

  it('exposes the current Dashboard section and member tab like the design preview', () => {
    const markup = read('./LmsNextDashboard.tsx');
    expect(markup).toContain("aria-current={section === key ? 'page' : undefined}");
    expect(markup).toContain("aria-current={tab === 'membership' ? 'page' : undefined}");
    expect(markup).toContain("aria-current={tab === 'courses' ? 'page' : undefined}");
  });
  it('styles both pagination directions independently of card action order', () => {
    const markup = read('./LmsNextDashboard.tsx');
    expect(markup).toContain('className="next-admin-pagination"');
    const rule = admin.match(/\.next-admin-pagination > button \{([^}]+)\}/)?.[1];
    expect(rule).toContain('min-height: 44px;');
    expect(rule).toContain('border: 1px solid var(--next-line);');
    expect(rule).toContain('border-radius: 999px;');
    expect(admin).toContain('.next-admin-pagination > button:hover:not(:disabled)');
  });

  it('uses existing secondary controls for account and dashboard error recovery', () => {
    for (const file of ['./AccountOverview.tsx', './LmsNextDashboard.tsx']) {
      expect(read(file)).toMatch(/<button\s+className="secondary-button"\s+onClick=/);
    }
  });

  it('does not override shared Dashboard hover styling inside admin', () => {
    expect(admin).not.toMatch(/\.learner-header \.next-admin-dashboard-nav\s*\{/);
    expect(admin).toContain(".next-admin-dashboard-nav[aria-current='page']");
  });

  it('gives lesson editing and destructive controls a deliberate touch area', () => {
    for (const selector of [
      '.next-admin-danger-text',
      '.next-admin-lesson-row button:not(.next-admin-danger-text)',
    ]) {
      const rule = admin.slice(admin.indexOf(`\n${selector} {`)).split('}')[0];
      expect(rule).toContain('min-width: 44px;');
      expect(rule).toContain('min-height: 44px;');
      expect(rule).toContain('border-radius: 12px;');
    }
  });

  it('keeps account control rounding and theme toggle scoped to the new UI', () => {
    expect(shared).toMatch(
      /html\[data-lms-next='true'\] \.theme-toggle \{\s*border: 0;\s*border-radius: 999px;/,
    );
    expect(shared).toMatch(
      /html\[data-lms-next='true'\]\s+:is\(\.member-profile-layout, \.next-account-preview, \.next-admin-dashboard-main\)\s+:is\(\.primary-button, \.secondary-button\) \{\s*border-radius: 999px;/,
    );
  });
});
