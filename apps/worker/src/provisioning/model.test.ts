import { describe, expect, it } from 'vitest';

import { paymentLmsEventSchema, payloadSha256 } from './model';

const valid = {
  correlation_id: 'correlation-123',
  event_id: 'event-payment-123',
  event_type: 'PAYMENT_CONFIRMED',
  financial: {
    accepted_amount: 149_000,
    currency: 'THB',
    provider_reference: 'payment-intent-123',
    state: 'PAID',
  },
  occurred_at: '2026-09-27T00:00:00.000Z',
  offer: { offer_code: 'course:sample-course', offer_id: 'offer-sample-123' },
  order_id: 'order-internal-123',
  order_reference: 'PP-123',
  purchaser: { display_name: 'Purchaser', email: 'payer@example.com' },
  purchase_id: 'purchase-123',
  recipient: { display_name: 'Recipient', email: 'student@example.com' },
  resources: [
    {
      fulfillment_id: 'fulfillment-sample-123',
      resource_code: 'SAMPLE',
      resource_id: '11111111-1111-4111-8111-111111111111',
      resource_type: 'COURSE',
    },
  ],
  schema_version: 1,
  source: { aggregate_version: 1, environment: 'staging', system: 'stripe-checkout' },
} as const;

describe('payment to LMS integration contract', () => {
  it('accepts the canonical version 1 envelope and rejects unsupported versions', () => {
    expect(paymentLmsEventSchema.safeParse(valid).success).toBe(true);
    expect(paymentLmsEventSchema.safeParse({ ...valid, schema_version: 2 }).success).toBe(false);
    expect(
      paymentLmsEventSchema.safeParse({
        ...valid,
        financial: { ...valid.financial, state: 'REFUNDED' },
      }).success,
    ).toBe(false);
  });

  it('keeps purchaser and recipient distinct and requires stable resource IDs', () => {
    const event = paymentLmsEventSchema.parse(valid);
    expect(event.purchaser.email).toBe('payer@example.com');
    expect(event.recipient.email).toBe('student@example.com');
    expect(
      paymentLmsEventSchema.safeParse({
        ...valid,
        resources: [{ ...valid.resources[0], resource_id: 'Sample Product Name' }],
      }).success,
    ).toBe(false);
  });

  it('hashes the stored payload', async () => {
    await expect(payloadSha256(JSON.stringify(valid))).resolves.toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects duplicate resources or fulfillment IDs before mutation', () => {
    expect(
      paymentLmsEventSchema.safeParse({
        ...valid,
        resources: [valid.resources[0], valid.resources[0]],
      }).success,
    ).toBe(false);
    expect(
      paymentLmsEventSchema.safeParse({
        ...valid,
        resources: [
          valid.resources[0],
          { ...valid.resources[0], resource_id: '22222222-2222-4222-8222-222222222222' },
        ],
      }).success,
    ).toBe(false);
  });
});
