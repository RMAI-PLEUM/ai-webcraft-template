import type { RuntimeConfigInput } from '@lms/config';
import type { Logger } from '@lms/logger';

import type { RuntimeConfig } from '@lms/config';

export interface Bindings extends RuntimeConfigInput {
  APP_ENV: string;
  APP_NAME: string;
  ASSETS?: Fetcher;
  BETTER_AUTH_SECRET: string;
  /**
   * Local only: a public copy of this shop (usually the demo site) whose logo and course
   * pictures Stripe's payment page may show. Stripe cannot fetch them from this computer.
   */
  CHECKOUT_IMAGE_SITE_URL?: string;
  DB: D1Database;
  DEV_PROVISION_KEY?: string;
  FREE_REGISTRATION_ENABLED?: string;
  LOG_LEVEL: string;
  MAIL_SEND_ENABLED?: string;
  MAIL_FROM?: string;
  MAIL_TEST_RECIPIENT_EMAIL?: string;
  RESEND_API_KEY?: string;
  OWNER_BOOTSTRAP_EMAIL?: string;
  OWNER_BOOTSTRAP_EXPIRES_AT?: string;
  OWNER_BOOTSTRAP_APPROVAL_ID?: string;
  MEDIA_DELIVERY?: R2Bucket;
  MEDIA_DELIVERY_BUCKET?: string;
  MEDIA_FILES?: R2Bucket;
  MEDIA_FILES_BUCKET?: string;
  MEDIA_MASTER?: R2Bucket;
  MEDIA_MASTER_BUCKET?: string;
  PLAYBACK_URL_TTL_SECONDS?: string;
  PUBLIC_APP_URL: string;
  R2_ACCESS_KEY_ID?: string;
  R2_ACCOUNT_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  RESOURCE_NAMESPACE: string;
  /** Stripe secret key (sk_test_… or sk_live_…). Set with `wrangler secret put`. */
  STRIPE_SECRET_KEY?: string;
  /** Signing secret of the Stripe webhook endpoint (whsec_…). */
  STRIPE_WEBHOOK_SECRET?: string;
  TURNSTILE_MODE: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY: string;
}

export interface Variables {
  config: RuntimeConfig;
  logger: Logger;
  requestId: string;
}

export type AppEnvironment = {
  Bindings: Bindings;
  Variables: Variables;
};
