import { describe, expect, it } from 'vitest';

import { ConfigurationError, parseRuntimeConfig } from './index';

const localConfig = {
  APP_ENV: 'local',
  APP_NAME: 'Course Shop',
  BETTER_AUTH_SECRET: 'local-test-secret-at-least-32-characters-long',
  DEV_PROVISION_KEY: 'local-provision-key-at-least-20',
  LOG_LEVEL: 'debug',
  PUBLIC_APP_URL: 'http://localhost:5173',
  RESOURCE_NAMESPACE: 'course-shop-local',
  TURNSTILE_MODE: 'test',
  TURNSTILE_SECRET_KEY: 'local-test-turnstile-secret',
};
const withoutProvisionKey: Partial<typeof localConfig> = { ...localConfig };
delete withoutProvisionKey.DEV_PROVISION_KEY;
const production = {
  ...withoutProvisionKey,
  APP_ENV: 'production',
  PUBLIC_APP_URL: 'https://learn.example.com',
  RESOURCE_NAMESPACE: 'course-shop-production',
  TURNSTILE_MODE: 'cloudflare',
};

describe('parseRuntimeConfig', () => {
  it('accepts an internally consistent local configuration', () => {
    expect(parseRuntimeConfig(localConfig)).toMatchObject({
      environment: 'local',
      resourceNamespace: 'course-shop-local',
    });
  });

  it('accepts any HTTPS domain for staging and production', () => {
    expect(parseRuntimeConfig(production).publicAppUrl.hostname).toBe('learn.example.com');
    expect(
      parseRuntimeConfig({
        ...production,
        APP_ENV: 'staging',
        PUBLIC_APP_URL: 'https://course-shop-staging.example-team.workers.dev',
        RESOURCE_NAMESPACE: 'course-shop-staging',
      }).environment,
    ).toBe('staging');
  });

  it('accepts the public demo on its own -demo namespace', () => {
    expect(
      parseRuntimeConfig({
        ...production,
        APP_ENV: 'demo',
        PUBLIC_APP_URL: 'https://lms-template-demo-staging.example-team.workers.dev',
        RESOURCE_NAMESPACE: 'lms-template-demo',
      }),
    ).toMatchObject({ environment: 'demo', resourceNamespace: 'lms-template-demo' });
    expect(() =>
      parseRuntimeConfig({
        ...production,
        APP_ENV: 'demo',
        RESOURCE_NAMESPACE: 'lms-template-production',
      }),
    ).toThrow('RESOURCE_NAMESPACE must be lowercase and end with -demo');
    expect(() =>
      parseRuntimeConfig({
        ...localConfig,
        APP_ENV: 'demo',
        PUBLIC_APP_URL: 'http://localhost:5173',
        RESOURCE_NAMESPACE: 'lms-template-demo',
      }),
    ).toThrow(ConfigurationError);
  });

  it('rejects plain HTTP or localhost outside local', () => {
    for (const url of ['http://learn.example.com', 'https://localhost:5173'])
      expect(() => parseRuntimeConfig({ ...production, PUBLIC_APP_URL: url })).toThrow(
        'PUBLIC_APP_URL does not match APP_ENV=production',
      );
  });

  it('requires a namespace that names its own environment', () => {
    expect(() =>
      parseRuntimeConfig({ ...production, RESOURCE_NAMESPACE: 'course-shop-staging' }),
    ).toThrow('RESOURCE_NAMESPACE must be lowercase and end with -production');
    expect(() =>
      parseRuntimeConfig({ ...localConfig, RESOURCE_NAMESPACE: 'Course-Shop-local' }),
    ).toThrow(ConfigurationError);
  });

  it('rejects missing configuration explicitly', () => {
    expect(() => parseRuntimeConfig({ ...localConfig, APP_ENV: '' })).toThrow(
      'APP_ENV is required',
    );
  });

  it('rejects local-only Turnstile mode and provisioning keys outside local', () => {
    expect(() => parseRuntimeConfig({ ...production, TURNSTILE_MODE: 'test' })).toThrow(
      'TURNSTILE_MODE=test is restricted to APP_ENV=local',
    );
    expect(() =>
      parseRuntimeConfig({ ...production, DEV_PROVISION_KEY: 'local-provision-key-at-least-20' }),
    ).toThrow(ConfigurationError);
  });

  it('enables Google OAuth only with both server-side credentials', () => {
    expect(
      parseRuntimeConfig({
        ...production,
        GOOGLE_OAUTH_ENABLED: 'true',
        GOOGLE_CLIENT_ID: 'fixture-client.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'fixture-client-secret',
      }).googleOAuth?.clientId,
    ).toBe('fixture-client.apps.googleusercontent.com');
    expect(() =>
      parseRuntimeConfig({
        ...production,
        GOOGLE_OAUTH_ENABLED: 'true',
        GOOGLE_CLIENT_ID: 'fixture-client.apps.googleusercontent.com',
      }),
    ).toThrow('Google OAuth requires both server-side credentials');
    expect(() =>
      parseRuntimeConfig({ ...production, GOOGLE_CLIENT_ID: 'fixture-client-id' }),
    ).toThrow('Google OAuth credentials require GOOGLE_OAUTH_ENABLED=true');
  });

  it('keeps free registration off by default and requires a mail provider if enabled', () => {
    expect(parseRuntimeConfig(production).freeRegistrationEnabled).toBe(false);
    expect(() => parseRuntimeConfig({ ...production, FREE_REGISTRATION_ENABLED: 'true' })).toThrow(
      'Free registration requires outbound email',
    );
    expect(() =>
      parseRuntimeConfig({
        ...production,
        FREE_REGISTRATION_ENABLED: 'true',
        MAIL_SEND_ENABLED: 'true',
      }),
    ).toThrow('Free registration requires a configured mail provider');
    expect(
      parseRuntimeConfig({
        ...production,
        FREE_REGISTRATION_ENABLED: 'true',
        MAIL_SEND_ENABLED: 'true',
        RESEND_API_KEY: 're_fixture_only',
        MAIL_FROM: 'Course Shop <hello@example.com>',
      }).freeRegistrationEnabled,
    ).toBe(true);
  });
});
