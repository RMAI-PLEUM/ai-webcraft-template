import { describe, expect, it, vi } from 'vitest';

import type { ApiErrorBody, HealthResponse } from '@lms/contracts';

import { app } from './app';
import type { Bindings } from './types';

function createBindings(databaseReady = true): Bindings {
  const first = databaseReady
    ? vi.fn().mockResolvedValue({ ok: 1 })
    : vi.fn().mockRejectedValue(new Error('database unavailable'));

  return {
    APP_ENV: 'local',
    APP_NAME: 'Course Shop',
    BETTER_AUTH_SECRET: 'local-test-secret-at-least-32-characters-long',
    DB: {
      prepare: vi.fn().mockReturnValue({ first }),
    } as unknown as D1Database,
    DEV_PROVISION_KEY: 'local-provision-key-at-least-20',
    LOG_LEVEL: 'error',
    PUBLIC_APP_URL: 'http://localhost:5173',
    RESOURCE_NAMESPACE: 'course-shop-local',
    TURNSTILE_MODE: 'test',
    TURNSTILE_SECRET_KEY: 'local-test-turnstile-secret',
  };
}

describe('worker foundation', () => {
  it('returns a healthy response with a correlation ID', async () => {
    const response = await app.request('http://local.test/health', {}, createBindings());
    const body = (await response.json()) as HealthResponse;

    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(body).toMatchObject({
      environment: 'local',
      service: 'course-shop-worker',
      status: 'ok',
    });
  });

  it('reports database readiness', async () => {
    const response = await app.request('http://local.test/health/ready', {}, createBindings());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      checks: { database: 'ready' },
      status: 'ready',
    });
  });

  it('fails readiness explicitly when D1 is unavailable', async () => {
    const response = await app.request('http://local.test/health/ready', {}, createBindings(false));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      checks: { database: 'not_ready' },
      status: 'not_ready',
    });
  });

  it('uses the common error contract for unknown routes', async () => {
    const response = await app.request('http://local.test/missing', {}, createBindings());
    const body = (await response.json()) as ApiErrorBody;

    expect(response.status).toBe(404);
    expect(body).toMatchObject({
      error: {
        category: 'validation',
        code: 'NOT_FOUND',
        message: 'The requested resource was not found',
      },
    });
    expect(body.error.requestId).toBe(response.headers.get('x-request-id'));
  });

  it('fails closed with a safe error when environment values are mixed', async () => {
    const response = await app.request(
      'http://local.test/health',
      {},
      {
        ...createBindings(),
        APP_ENV: 'production',
      },
    );
    const body = (await response.json()) as ApiErrorBody;

    expect(response.status).toBe(500);
    expect(body).toMatchObject({
      error: {
        category: 'invariant',
        code: 'CONFIGURATION_INVALID',
        message: 'The service configuration is invalid',
      },
    });
    expect(body.error.requestId).toBe(response.headers.get('x-request-id'));
  });
});
