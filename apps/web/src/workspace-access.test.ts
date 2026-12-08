import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadSelfAccount } from './account-security';
import { demoCourse } from './demo-course';
import { LearningShell } from './LearningShell';
import { StudentDashboard } from './StudentDashboard';
import { canOpenWorkspace, isWorkspaceView } from './workspace-access';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('server-derived workspace presentation', () => {
  it.each([null, { role: 'student' as const }])(
    'hides controls for unknown/student state',
    (self) => {
      expect(canOpenWorkspace(self)).toBe(false);
    },
  );

  it.each(['admin', 'super_admin'] as const)(
    'retains workspace for the existing %s role',
    (role) => {
      expect(canOpenWorkspace({ role })).toBe(true);
    },
  );

  it.each(['access', 'media', 'provisioning', 'studio'])(
    'guards the %s workspace view in addition to its navigation controls',
    (view) => expect(isWorkspaceView(view)).toBe(true),
  );

  it.each(['dashboard', 'learn'])('does not restrict the normal %s view', (view) => {
    expect(isWorkspaceView(view)).toBe(false);
  });

  it('rejects an unknown server role instead of displaying a workspace', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          account: {
            id: 'fixture-user',
            email: 'fixture@example.test',
            role: 'owner',
            twoFactorEnabled: true,
          },
        }),
      ),
    );
    await expect(loadSelfAccount()).rejects.toThrow('ACCOUNT_RESPONSE_INVALID');
  });
});

describe('role-aware learner navigation', () => {
  it.each([false, true])('renders the admin workspace only when allowed=%s', (allowed) => {
    vi.stubEnv('DEV', true);
    const html = renderToStaticMarkup(
      createElement(StudentDashboard, {
        onOpenCourse: vi.fn(),
        onOpenStudio: allowed ? vi.fn() : null,
      }),
    );
    expect(html.includes('class="site-frame')).toBe(!allowed);
    if (!allowed) expect(html).toContain('aria-label="บัญชีของฉัน"');
  });

  it.each([false, true])('renders the lesson studio link only when allowed=%s', (allowed) => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const html = renderToStaticMarkup(
      createElement(LearningShell, {
        course: demoCourse,
        onBack: vi.fn(),
        onOpenStudio: allowed ? vi.fn() : null,
      }),
    );
    expect(html.includes('จัดการคอร์ส')).toBe(allowed);
    expect(html).toContain('next-completion-button');
  });
});
