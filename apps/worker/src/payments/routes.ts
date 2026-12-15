import type { Context, Hono } from 'hono';
import { activeTheme, checkoutBrand, fromMinorUnits, shop, toMinorUnits } from '@lms/shop';

import { createAuth } from '../auth/better-auth';
import { enforceRateLimit } from '../auth/security';
import { deliverCommunications } from '../communication/delivery';
import { AppError } from '../errors';
import { payloadSha256, paymentLmsEventSchema, type PaymentLmsEvent } from '../provisioning/model';
import {
  processIntegrationEvent,
  recordIntegrationBoundaryFailure,
} from '../provisioning/repository';
import { accountGateway } from '../provisioning/routes';
import type { AppEnvironment, Bindings } from '../types';
import { demoCheckoutEnabled, demoCheckoutUrl, registerDemoCheckoutRoutes } from './demo-checkout';
import { createStripeCheckout, publicImageUrl, verifyStripeSignature } from './stripe';

const MAX_WEBHOOK_BYTES = 256 * 1024;

type StripeSession = {
  id: string;
  payment_intent: string | null;
  payment_status: string;
  amount_total: number | null;
  currency: string | null;
  metadata?: Record<string, string> | null;
  customer_details?: { email?: string | null; name?: string | null } | null;
};
type StripeCharge = {
  payment_intent: string | null;
  refunded: boolean;
  amount_refunded: number;
  currency?: string | null;
};
type StripeEvent = { id: string; type: string; created: number; data: { object: unknown } };

function notFound(): AppError {
  return new AppError('NOT_FOUND', 'Not found', 404, 'validation');
}

/** Both Stripe secrets must be present before the shop can sell anything. */
export function stripeConfigured(env: Bindings): boolean {
  return (
    /^(sk|rk)_(test|live)_/.test(env.STRIPE_SECRET_KEY ?? '') &&
    (env.STRIPE_WEBHOOK_SECRET ?? '').startsWith('whsec_')
  );
}

export type SellableCourse = {
  id: string;
  slug: string;
  title: string;
  price: number;
  /** The cover uploaded in the course editor, when there is one. */
  thumbnailMediaId: string | null;
};

/** Published, listed, not "coming soon" and priced above zero. */
export async function sellableCourse(db: D1Database, slug: string): Promise<SellableCourse | null> {
  const row = await db
    .prepare(
      `SELECT c.id, c.slug, cp.title, s.price, cp.thumbnail_media_id AS thumbnailMediaId
       FROM course c JOIN course_publication cp ON cp.id = c.published_publication_id
       JOIN course_storefront s ON s.course_id = c.id
       WHERE c.slug = ? AND c.status = 'PUBLISHED' AND cp.visibility = 'LISTED'
         AND s.coming_soon = 0 AND s.price IS NOT NULL AND s.price > 0`,
    )
    .bind(slug)
    .first<SellableCourse>();
  return row ?? null;
}

function party(email: string, name: string | null | undefined) {
  const displayName = (name?.trim() || email.split('@')[0] || 'ผู้เรียน').slice(0, 120);
  return { display_name: displayName, email };
}

function baseEvent(input: {
  stripeEvent: StripeEvent;
  paymentIntent: string;
  environment: 'local' | 'staging' | 'production';
  course: { id: string; slug: string };
  email: string;
  name: string | null | undefined;
  amount: number;
  currency: string;
}) {
  return {
    schema_version: 1 as const,
    event_id: `stripe_${input.stripeEvent.id}`,
    correlation_id: input.paymentIntent,
    purchase_id: `stripe_${input.paymentIntent}`,
    order_id: input.paymentIntent,
    order_reference: `ORDER-${input.paymentIntent.slice(-12).toUpperCase()}`,
    occurred_at: new Date(input.stripeEvent.created * 1000).toISOString(),
    offer: { offer_code: `course:${input.course.slug}`, offer_id: `course_${input.course.id}` },
    purchaser: party(input.email, input.name),
    recipient: party(input.email, input.name),
    resources: [
      {
        fulfillment_id: `stripe_${input.paymentIntent}_course`,
        resource_code: input.course.slug.slice(0, 80),
        resource_id: input.course.id,
        resource_type: 'COURSE' as const,
      },
    ],
    source: {
      aggregate_version: 1,
      environment: input.environment,
      system: 'stripe-checkout' as const,
    },
    financial: {
      accepted_amount: input.amount,
      currency: input.currency.toUpperCase(),
      provider_reference: input.paymentIntent,
      state: 'PAID' as const,
    },
  };
}

/** Maps a Stripe event to the LMS purchase contract, or null when it is not for this shop. */
export async function lmsEventFor(
  context: Context<AppEnvironment>,
  stripeEvent: StripeEvent,
): Promise<PaymentLmsEvent | null> {
  const environment = context.get('config').environment;
  // The public demo sells nothing: no Stripe event is ever for it.
  if (environment === 'demo') return null;
  if (
    stripeEvent.type === 'checkout.session.completed' ||
    stripeEvent.type === 'checkout.session.async_payment_succeeded'
  ) {
    const session = stripeEvent.data.object as StripeSession;
    // One Stripe account may serve several shops or environments: only take our own sessions.
    if (session.metadata?.lms_namespace !== context.env.RESOURCE_NAMESPACE) return null;
    if (session.payment_status !== 'paid' || !session.payment_intent) return null;
    const email = session.customer_details?.email?.trim().toLowerCase();
    const courseId = session.metadata.lms_course_id;
    const course = courseId
      ? await context.env.DB.prepare('SELECT id, slug FROM course WHERE id = ?')
          .bind(courseId)
          .first<{ id: string; slug: string }>()
      : null;
    if (!email || !course || !session.currency || session.amount_total == null) {
      throw new AppError(
        'STRIPE_SESSION_INVALID',
        'Stripe session is incomplete',
        400,
        'validation',
      );
    }
    return paymentLmsEventSchema.parse({
      ...baseEvent({
        stripeEvent,
        paymentIntent: session.payment_intent,
        environment,
        course,
        email,
        name: session.customer_details?.name,
        amount: session.amount_total,
        currency: session.currency,
      }),
      event_type: 'PAYMENT_CONFIRMED',
    });
  }
  if (stripeEvent.type === 'charge.refunded') {
    const charge = stripeEvent.data.object as StripeCharge;
    // Partial refunds keep access; only a full refund removes the course.
    if (!charge.refunded || !charge.payment_intent) return null;
    const original = await context.env.DB.prepare(
      `SELECT pp.recipient_email AS email, pri.resource_id AS courseId, c.slug
       FROM purchase_provisioning pp
       JOIN purchase_resource_intent pri ON pri.provisioning_id = pp.id
       JOIN course c ON c.id = pri.resource_id
       WHERE pp.order_id = ? LIMIT 1`,
    )
      .bind(charge.payment_intent)
      .first<{ email: string; courseId: string; slug: string }>();
    if (!original) return null;
    const event = baseEvent({
      stripeEvent,
      paymentIntent: charge.payment_intent,
      environment,
      course: { id: original.courseId, slug: original.slug },
      email: original.email,
      name: null,
      amount: charge.amount_refunded,
      currency: charge.currency ?? shop.currency,
    });
    return paymentLmsEventSchema.parse({
      ...event,
      event_type: 'REFUND_COMPLETED',
      source: { ...event.source, aggregate_version: 2 },
      financial: { ...event.financial, state: 'REFUNDED' },
    });
  }
  return null;
}

/**
 * A signed-in buyer pays with their own account's email, so the purchase unlocks the course in the
 * account they are using rather than starting a second one that waits for an activation email.
 * Anyone else types an email on Stripe's page, as before.
 */
async function signedInEmail(context: Context<AppEnvironment>): Promise<string | undefined> {
  if (!context.req.header('Cookie')) return undefined;
  try {
    const auth = createAuth(context.env.DB, context.get('config'));
    const session = await auth.api.getSession({ headers: context.req.raw.headers });
    const email = session?.user.email?.trim();
    return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined;
  } catch {
    return undefined;
  }
}

export function registerPaymentRoutes(app: Hono<AppEnvironment>): void {
  registerDemoCheckoutRoutes(app, stripeConfigured, sellableCourse);

  app.post('/api/public/courses/:slug/checkout', async (context) => {
    const demo = demoCheckoutEnabled(context.env, stripeConfigured);
    if (!demo && !stripeConfigured(context.env)) throw notFound();
    const course = await sellableCourse(context.env.DB, context.req.param('slug'));
    if (!course) throw notFound();
    if (demo) {
      // Local template preview without Stripe test keys: a simulated page, no payment records.
      context.header('Cache-Control', 'no-store');
      return context.json({
        url: demoCheckoutUrl(context.get('config').publicAppUrl, course.slug),
      });
    }
    await enforceRateLimit(
      context.env.DB,
      'COURSE_CHECKOUT',
      context.req.header('CF-Connecting-IP') ?? 'unknown',
      { limit: 10, windowSeconds: 10 * 60 },
    );
    const config = context.get('config');
    const page = new URL(`/courses/${encodeURIComponent(course.slug)}`, config.publicAppUrl);
    const customerEmail = await signedInEmail(context);
    const brand = checkoutBrand(shop, activeTheme());
    const extras = shop.courses[course.slug];
    const details = extras?.checkoutDetails?.trim();
    const cover =
      extras?.checkoutImage ??
      extras?.cover ??
      (course.thumbnailMediaId
        ? `/api/public/courses/${encodeURIComponent(course.slug)}/cover`
        : undefined);
    // Stripe cannot fetch pictures from this computer, so the local shop borrows the demo site's.
    const imageSite =
      config.environment === 'local' && context.env.CHECKOUT_IMAGE_SITE_URL
        ? context.env.CHECKOUT_IMAGE_SITE_URL
        : config.publicAppUrl;
    const icon = publicImageUrl(brand.iconPath, imageSite);
    const product = publicImageUrl(cover, imageSite);
    let url: string;
    try {
      const order = {
        secretKey: context.env.STRIPE_SECRET_KEY!,
        unitAmount: toMinorUnits(course.price, shop.currency),
        currency: shop.currency,
        locale: shop.locale,
        productName: course.title,
        ...(details ? { productDetails: details } : {}),
        successUrl: `${page.href}?checkout=success`,
        cancelUrl: `${page.href}?checkout=cancel`,
        ...(customerEmail ? { customerEmail } : {}),
        metadata: {
          lms_course_id: course.id,
          lms_course_slug: course.slug,
          lms_environment: config.environment,
          lms_namespace: context.env.RESOURCE_NAMESPACE,
          price: String(course.price),
        },
        brand,
        images: { ...(icon ? { icon } : {}), ...(product ? { product } : {}) },
      };
      url = await createStripeCheckout(order, (reason) =>
        context.get('logger').warn('payment.checkout_look_refused', { reason }),
      );
    } catch (cause) {
      context.get('logger').error('payment.checkout_failed', {
        reason: cause instanceof Error ? cause.message : 'unknown',
      });
      throw new AppError('CHECKOUT_UNAVAILABLE', 'Checkout is unavailable', 503, 'dependency');
    }
    context.header('Cache-Control', 'no-store');
    return context.json({ url });
  });

  app.post('/api/integrations/stripe/webhook', async (context) => {
    if (!stripeConfigured(context.env)) throw notFound();
    const rawBody = await context.req.text();
    if (!rawBody || rawBody.length > MAX_WEBHOOK_BYTES) {
      throw new AppError('INVALID_EVENT_BODY', 'Webhook body is invalid', 400, 'validation');
    }
    const verified = await verifyStripeSignature({
      rawBody,
      header: context.req.header('Stripe-Signature') ?? null,
      secret: context.env.STRIPE_WEBHOOK_SECRET!,
    });
    if (!verified) {
      await recordIntegrationBoundaryFailure(context.env.DB, 'AUTHENTICATION_FAILURE');
      context.get('logger').warn('payment.webhook_signature_rejected', {});
      throw new AppError('INTEGRATION_AUTHENTICATION_FAILED', 'Rejected', 401, 'authorization');
    }
    const event = await lmsEventFor(context, JSON.parse(rawBody) as StripeEvent);
    if (!event) return context.json({ ignored: true });
    const eventBody = JSON.stringify(event);
    const result = await processIntegrationEvent({
      accounts: accountGateway(context.env, context.get('config')),
      database: context.env.DB,
      event,
      payloadHash: await payloadSha256(eventBody),
      rawBody: eventBody,
    });
    context.get('logger').info('payment.webhook_processed', {
      amount: fromMinorUnits(event.financial.accepted_amount, event.financial.currency),
      event_id: event.event_id,
      event_type: event.event_type,
      purchase_id: event.purchase_id,
      replay: result.replay,
      status: result.status,
    });
    if (event.event_type === 'PAYMENT_CONFIRMED' && result.status === 'COMPLETED') {
      try {
        context.executionCtx.waitUntil(
          deliverCommunications(context.env, { purchaseId: event.purchase_id }).catch(
            () => undefined,
          ),
        );
      } catch {
        // No execution context outside the Worker runtime: the scheduled sender delivers it.
      }
    }
    // A non-2xx keeps the event in Stripe's retry queue; REVIEW_REQUIRED is stored, so ack it.
    return context.json({ status: result.status });
  });
}
