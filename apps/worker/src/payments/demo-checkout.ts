import type { Hono } from 'hono';
import { shop } from '@lms/shop';

import { AppError } from '../errors';
import type { AppEnvironment, Bindings } from '../types';

/** The web page that stands in for Stripe Checkout while previewing templates locally. */
export const DEMO_CHECKOUT_PAGE = '/demo-checkout/';

type StripeCheck = (env: Bindings) => boolean;

/**
 * A simulated checkout on a local worker without Stripe test keys, and always on the public
 * demo (which never charges, even if Stripe keys were set by mistake). Staging and production
 * never offer it: without Stripe they sell nothing, as before.
 */
export function demoCheckoutEnabled(env: Bindings, stripeConfigured: StripeCheck): boolean {
  return env.APP_ENV === 'demo' || (env.APP_ENV === 'local' && !stripeConfigured(env));
}

/** Where the local checkout button goes instead of Stripe. */
export function demoCheckoutUrl(publicAppUrl: URL | string, slug: string): string {
  return new URL(`${DEMO_CHECKOUT_PAGE}${encodeURIComponent(slug)}`, publicAppUrl).href;
}

type SellableLookup = (
  db: D1Database,
  slug: string,
) => Promise<{ slug: string; title: string; price: number } | null>;

/**
 * Read-only order summary for the simulated checkout page. It never creates an order,
 * payment, outbox event or access grant; outside local development and the demo it does not exist.
 */
export function registerDemoCheckoutRoutes(
  app: Hono<AppEnvironment>,
  stripeConfigured: StripeCheck,
  sellableCourse: SellableLookup,
): void {
  app.get('/api/local-demo/checkout/:slug', async (context) => {
    const notFound = new AppError('NOT_FOUND', 'Not found', 404, 'validation');
    if (!demoCheckoutEnabled(context.env, stripeConfigured)) throw notFound;
    const course = await sellableCourse(context.env.DB, context.req.param('slug'));
    if (!course) throw notFound;
    context.header('Cache-Control', 'no-store');
    return context.json({
      course: { slug: course.slug, title: course.title, price: course.price },
      currency: shop.currency,
      simulated: true,
    });
  });
}
