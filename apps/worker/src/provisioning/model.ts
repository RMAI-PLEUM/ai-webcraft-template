import { z } from 'zod';

import { recordIdSchema } from '../ids';

export const PAYMENT_EVENT_TYPES = [
  'PAYMENT_CONFIRMED',
  'REFUND_COMPLETED',
  'PAYMENT_REVERSED',
  'DISPUTE_OPENED',
  'DISPUTE_RESOLVED',
] as const;

const stableId = z
  .string()
  .trim()
  .min(8)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/);
const normalizedEmail = z
  .email()
  .max(254)
  .refine((value) => value === value.trim().toLowerCase(), 'Email must be normalized');
const party = z.strictObject({
  display_name: z.string().trim().min(1).max(120),
  email: normalizedEmail,
});
const resource = z.strictObject({
  fulfillment_id: stableId,
  resource_code: z.string().trim().min(1).max(80).nullable().default(null),
  resource_id: recordIdSchema,
  resource_type: z.literal('COURSE'),
});
const common = z.strictObject({
  correlation_id: stableId,
  event_id: stableId,
  event_type: z.enum(PAYMENT_EVENT_TYPES),
  financial: z.strictObject({
    accepted_amount: z.number().int().nonnegative(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    provider_reference: z.string().trim().min(1).max(200).nullable(),
    state: z.enum(['PAID', 'DISPUTED', 'REFUNDED', 'REVERSED']),
  }),
  occurred_at: z.iso.datetime({ offset: false }),
  offer: z.strictObject({
    offer_code: z.string().trim().min(1).max(120),
    offer_id: stableId,
  }),
  order_id: stableId,
  order_reference: z.string().trim().min(1).max(120),
  purchaser: party,
  purchase_id: stableId,
  recipient: party,
  resources: z.array(resource).min(1).max(50),
  schema_version: z.literal(1),
  source: z.strictObject({
    aggregate_version: z.number().int().positive(),
    environment: z.enum(['local', 'staging', 'production']),
    system: z.literal('stripe-checkout'),
  }),
});

export const paymentLmsEventSchema = z
  .discriminatedUnion('event_type', [
    common.extend({ event_type: z.literal('PAYMENT_CONFIRMED') }),
    common.extend({ event_type: z.literal('REFUND_COMPLETED') }),
    common.extend({ event_type: z.literal('PAYMENT_REVERSED') }),
    common.extend({ event_type: z.literal('DISPUTE_OPENED') }),
    common.extend({
      event_type: z.literal('DISPUTE_RESOLVED'),
      resolution: z.enum(['LOST', 'WON']),
    }),
  ])
  .superRefine((event, context) => {
    const fulfillmentIds = new Set<string>();
    const resourceIds = new Set<string>();
    for (const [index, resource] of event.resources.entries()) {
      const key = `${resource.resource_type}:${resource.resource_id}`;
      if (fulfillmentIds.has(resource.fulfillment_id) || resourceIds.has(key)) {
        context.addIssue({
          code: 'custom',
          message: 'Resources and fulfillment IDs must be unique',
          path: ['resources', index],
        });
      }
      fulfillmentIds.add(resource.fulfillment_id);
      resourceIds.add(key);
    }
    const expected = {
      DISPUTE_OPENED: 'DISPUTED',
      PAYMENT_CONFIRMED: 'PAID',
      PAYMENT_REVERSED: 'REVERSED',
      REFUND_COMPLETED: 'REFUNDED',
    } as const;
    if (event.event_type !== 'DISPUTE_RESOLVED') {
      if (event.financial.state !== expected[event.event_type]) {
        context.addIssue({
          code: 'custom',
          message: `${event.event_type} has an inconsistent financial state`,
          path: ['financial', 'state'],
        });
      }
      return;
    }
    const valid =
      (event.resolution === 'WON' && event.financial.state === 'PAID') ||
      (event.resolution === 'LOST' && event.financial.state === 'REVERSED');
    if (!valid) {
      context.addIssue({
        code: 'custom',
        message: 'Dispute resolution and financial state disagree',
        path: ['financial', 'state'],
      });
    }
  });

export type PaymentLmsEvent = z.infer<typeof paymentLmsEventSchema>;
export type PaymentConfirmedEvent = Extract<PaymentLmsEvent, { event_type: 'PAYMENT_CONFIRMED' }>;

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function payloadSha256(rawBody: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawBody)));
}

export function canonicalFinancialState(event: PaymentLmsEvent) {
  return event.financial.state;
}
