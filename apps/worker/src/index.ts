import { app } from './app';
import { bootstrapOwner } from './auth/owner-bootstrap';
import { deliverCommunications } from './communication/delivery';
import { detectCommunicationIssues } from './communication/operations';
import { cleanupExpiredMediaUploads } from './media/domain-routes';
import { detectProvisioningIssues } from './provisioning/repository';
import { demoMode, withDemoHeaders } from './demo/demo-mode';
import type { Bindings } from './types';

async function route(request: Request, env: Bindings, context: ExecutionContext) {
  if (
    [
      '/activate',
      '/login',
      '/forgot-password',
      '/reset-password',
      '/activation/request',
      '/account/security',
      '/account/profile',
      '/account/settings',
      '/admin/members',
      '/classroom',
      '/community',
      '/i',
      '/join',
    ].includes(new URL(request.url).pathname) &&
    env.ASSETS
  ) {
    const result = await env.ASSETS.fetch(request);
    const response = new Response(result.body, result);
    response.headers.set('Cache-Control', 'no-store, private');
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return response;
  }
  return app.fetch(request, env, context);
}

export default {
  async fetch(request, env, context) {
    const response = await route(request, env, context);
    // The public demo may only be framed by its own pages (the gallery on the same address).
    return demoMode(env) ? withDemoHeaders(response) : response;
  },
  scheduled(_controller, env, context) {
    // Delivery waits for the owner account, so its email leaves in this tick, not the next one.
    context.waitUntil(
      bootstrapOwner(env)
        .catch(() => {
          console.error(
            JSON.stringify({
              event: 'owner_bootstrap.failed',
              code: 'BOOTSTRAP_REQUIRES_REVIEW',
            }),
          );
        })
        .then(() => deliverCommunications(env))
        .then((counts) => {
          console.log(
            JSON.stringify({ event: 'communication.provider_acceptance.completed', ...counts }),
          );
        })
        .catch(() => {
          console.error(
            JSON.stringify({
              event: 'communication.delivery.failed',
              code: 'COMMUNICATION_REQUIRES_REVIEW',
            }),
          );
        }),
    );
    context.waitUntil(
      detectCommunicationIssues(env.DB)
        .then((counts) => {
          console.log(
            JSON.stringify({ event: 'communication.reconciliation.completed', ...counts }),
          );
          if (counts.openedCases > 0)
            console.warn(
              JSON.stringify({
                event: 'communication.attention.required',
                openedCases: counts.openedCases,
              }),
            );
        })
        .catch(() => {
          console.error(
            JSON.stringify({
              event: 'communication.reconciliation.failed',
              code: 'COMMUNICATION_REQUIRES_REVIEW',
            }),
          );
        }),
    );
    if (_controller.cron === '15 */6 * * *') {
      context.waitUntil(
        cleanupExpiredMediaUploads(env)
          .then((result) => {
            console.log(
              JSON.stringify({
                aborted: result.aborted,
                event: 'media.orphan_cleanup.completed',
                failed: result.failed,
              }),
            );
          })
          .catch(() => {
            console.error(
              JSON.stringify({
                event: 'media.orphan_cleanup.failed',
                code: 'MEDIA_CLEANUP_REQUIRES_REVIEW',
              }),
            );
          }),
      );
    }
    context.waitUntil(
      detectProvisioningIssues(env.DB)
        .then((provisioning) => {
          console.log(
            JSON.stringify({
              ...provisioning,
              event: 'provisioning.reconciliation.completed',
            }),
          );
        })
        .catch(() => {
          console.error(
            JSON.stringify({
              event: 'provisioning.reconciliation.failed',
              code: 'PROVISIONING_REQUIRES_REVIEW',
            }),
          );
        }),
    );
  },
} satisfies ExportedHandler<Bindings>;
