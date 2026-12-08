import { describe, expect, it, vi } from 'vitest';

import { app } from './app';
import type { Bindings } from './types';

function bindings(): Bindings {
  return {
    APP_ENV: 'local',
    APP_NAME: 'Course Shop',
    BETTER_AUTH_SECRET: 'local-test-secret-at-least-32-characters-long',
    DB: { prepare: vi.fn().mockReturnValue({}) } as unknown as D1Database,
    DEV_PROVISION_KEY: 'local-provision-key-at-least-20',
    LOG_LEVEL: 'error',
    PUBLIC_APP_URL: 'http://localhost:5173',
    RESOURCE_NAMESPACE: 'course-shop-local',
    TURNSTILE_MODE: 'test',
    TURNSTILE_SECRET_KEY: 'local-test-turnstile-secret',
  };
}

async function post(path: string, headers: Record<string, string> = {}) {
  return app.request(`http://localhost:5173${path}`, { headers, method: 'POST' }, bindings());
}

describe('same-site mutation guard', () => {
  it('denies state changes that carry a foreign Origin', async () => {
    const response = await post('/api/admin/anything', { Origin: 'https://evil.example' });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'ORIGIN_DENIED' } });
  });

  it('denies a sibling-subdomain Origin', async () => {
    const response = await post('/api/learning/anything', { Origin: 'https://x.localhost:5173' });
    expect(response.status).toBe(403);
  });

  it('denies a browser request without Origin that is marked cross-site or same-site', async () => {
    for (const site of ['cross-site', 'same-site']) {
      const response = await post('/api/learning/anything', { 'Sec-Fetch-Site': site });
      expect(response.status).toBe(403);
    }
  });

  it('lets this site through, including requests that omit Origin', async () => {
    for (const headers of [
      { Origin: 'http://localhost:5173' },
      { 'Sec-Fetch-Site': 'same-origin' },
      {},
    ]) {
      const response = await post('/api/learning/anything', headers);
      expect(response.status).not.toBe(403);
    }
  });

  it('never blocks reads, Better Auth, or signed integration calls', async () => {
    const read = await app.request(
      'http://localhost:5173/health',
      { headers: { Origin: 'https://evil.example' } },
      bindings(),
    );
    expect(read.status).toBe(200);
    for (const path of ['/api/auth/sign-in/email', '/api/integrations/payment/health']) {
      const response = await post(path, { Origin: 'https://evil.example' });
      expect(await response.clone().text()).not.toContain('"ORIGIN_DENIED"');
    }
  });
});
