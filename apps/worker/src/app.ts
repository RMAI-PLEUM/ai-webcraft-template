import { ConfigurationError, parseRuntimeConfig } from '@lms/config';
import type { HealthResponse, ReadinessResponse } from '@lms/contracts';
import { createLogger } from '@lms/logger';
import { Hono } from 'hono';

import { AppError, jsonError } from './errors';
import { requireSameSiteMutations } from './origin-guard';
import { demoReadOnly } from './demo/demo-mode';
import { registerAccessRoutes } from './access/routes';
import { registerAuthRoutes } from './auth/routes';
import { registerOwnerSetupRoute } from './auth/owner-routes';
import { registerTestMailRoute } from './communication/test-mail';
import { freeRegistrationAllowed } from './auth/better-auth';
import { registerCourseRoutes } from './course/routes';
import { registerCourseEditorRoutes } from './course/editor-routes';
import { registerMediaRoutes } from './media/domain-routes';
import { registerPaymentRoutes } from './payments/routes';
import { registerProgressRoutes } from './progress/routes';
import { registerProvisioningRoutes } from './provisioning/routes';
import { registerCommunicationRoutes } from './communication/routes';
import { registerCommunityRoutes } from './community/routes';
import { registerMemberRoutes } from './members/routes';
import { registerNextMemberRoutes } from './members/next-routes';
import type { AppEnvironment } from './types';

export const app = new Hono<AppEnvironment>();

app.use('*', async (context, next) => {
  const requestId = crypto.randomUUID();
  context.set('requestId', requestId);
  context.header('x-request-id', requestId);
  const path = new URL(context.req.url).pathname;

  const config = parseRuntimeConfig(context.env);
  const logger = createLogger(config.logLevel, {
    environment: config.environment,
    request_id: requestId,
    service: 'worker',
  });
  const startedAt = performance.now();

  context.set('config', config);
  context.set('logger', logger);

  try {
    await next();
  } finally {
    // Apply after the handler too: a raw Better Auth Response replaces pre-handler headers.
    if (
      path.startsWith('/api/auth/') ||
      path === '/api/account/me' ||
      path === '/api/account/recent-auth'
    ) {
      context.header('Cache-Control', 'no-store, private');
      context.header('Referrer-Policy', 'no-referrer');
      context.header('X-Robots-Tag', 'noindex, nofollow');
    }
    logger.info('http.request.completed', {
      duration_ms: Math.round(performance.now() - startedAt),
      method: context.req.method,
      path: new URL(context.req.url).pathname,
      status: context.res.status,
    });
  }
});

app.use('/api/*', requireSameSiteMutations);
// The public demo saves nothing: every write except its own sign-in and checkout is refused.
app.use('/api/*', demoReadOnly);

app.get('/health', (context) => {
  const config = context.get('config');
  const response: HealthResponse = {
    environment: config.environment,
    requestId: context.get('requestId'),
    service: 'course-shop-worker',
    status: 'ok',
    timestamp: new Date().toISOString(),
  };

  return context.json(response);
});

// Public widget configuration only. Never serialize runtime config or provider secrets.
app.get('/api/account/recovery-config', (context) => {
  const config = context.get('config');
  const local = config.environment === 'local';
  const siteKey = context.env.TURNSTILE_SITE_KEY ?? '';
  context.header('Cache-Control', 'no-store');
  return context.json({
    freeRegistrationEnabled: freeRegistrationAllowed(config),
    googleSignInEnabled: Boolean(config.googleOAuth),
    mode: local ? 'local' : 'cloudflare',
    siteKey: /^0x[a-zA-Z0-9_-]{10,100}$/.test(siteKey) ? siteKey : null,
  });
});

app.get('/health/ready', async (context) => {
  const config = context.get('config');

  try {
    const result = await context.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();

    if (result?.ok !== 1) {
      throw new AppError(
        'DATABASE_NOT_READY',
        'Database readiness check failed',
        503,
        'dependency',
      );
    }

    const response: ReadinessResponse = {
      checks: {
        database: 'ready',
      },
      environment: config.environment,
      requestId: context.get('requestId'),
      service: 'course-shop-worker',
      status: 'ready',
      timestamp: new Date().toISOString(),
    };

    return context.json(response);
  } catch (error) {
    context.get('logger').error('health.readiness.failed', {
      error_name: error instanceof Error ? error.name : 'UnknownError',
    });

    const response: ReadinessResponse = {
      checks: {
        database: 'not_ready',
      },
      environment: config.environment,
      requestId: context.get('requestId'),
      service: 'course-shop-worker',
      status: 'not_ready',
      timestamp: new Date().toISOString(),
    };

    return context.json(response, 503);
  }
});

registerAuthRoutes(app);
registerOwnerSetupRoute(app);
registerTestMailRoute(app);
registerPaymentRoutes(app);
registerAccessRoutes(app);
registerCourseRoutes(app);
registerCourseEditorRoutes(app);
registerMediaRoutes(app);
registerProgressRoutes(app);
registerProvisioningRoutes(app);
registerCommunicationRoutes(app);
registerCommunityRoutes(app);
registerMemberRoutes(app);
registerNextMemberRoutes(app);

app.get('/api', (context) =>
  context.json({
    environment: context.get('config').environment,
    requestId: context.get('requestId'),
    service: 'course-shop-api',
    status: 'foundation_ready',
  }),
);

app.notFound((context) => {
  const path = new URL(context.req.url).pathname;
  if (context.env.ASSETS && !path.startsWith('/api/') && !path.startsWith('/health')) {
    return context.env.ASSETS.fetch(context.req.raw);
  }
  return jsonError(
    context,
    'validation',
    'NOT_FOUND',
    'The requested resource was not found',
    context.get('requestId'),
    404,
  );
});

app.onError((error, context) => {
  const requestId = context.get('requestId') || crypto.randomUUID();
  const logger = context.get('logger');

  logger?.error('http.request.failed', {
    error_code:
      error instanceof AppError || error instanceof ConfigurationError
        ? error.code
        : 'INTERNAL_ERROR',
    error_name: error.name,
  });

  if (error instanceof AppError) {
    return jsonError(context, error.category, error.code, error.message, requestId, error.status);
  }

  if (error instanceof ConfigurationError) {
    return jsonError(
      context,
      'invariant',
      error.code,
      'The service configuration is invalid',
      requestId,
      500,
    );
  }

  return jsonError(
    context,
    'unknown',
    'INTERNAL_ERROR',
    'An unexpected error occurred',
    requestId,
    500,
  );
});
