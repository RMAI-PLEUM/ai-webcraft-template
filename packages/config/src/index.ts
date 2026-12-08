import type { AppEnvironment } from '@lms/contracts';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface RuntimeConfig {
  passwordOnlyAuthentication?: boolean;
  freeRegistrationEnabled?: boolean;
  mailSendEnabled?: boolean;
  googleOAuth?: { clientId: string; clientSecret: string };
  appName: string;
  betterAuthSecret: string;
  developmentProvisionKey?: string;
  environment: AppEnvironment;
  logLevel: LogLevel;
  publicAppUrl: URL;
  resourceNamespace: string;
  turnstileMode: 'cloudflare' | 'test';
  turnstileSecretKey: string;
}

export interface RuntimeConfigInput {
  AUTH_PASSWORD_ONLY_ENABLED?: string;
  FREE_REGISTRATION_ENABLED?: string;
  MAIL_SEND_ENABLED?: string;
  GOOGLE_OAUTH_ENABLED?: string;
  GOOGLE_OAUTH_CREDENTIALS_STAGED?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  MAIL_FROM?: string;
  RESEND_API_KEY?: string;
  APP_ENV?: string;
  APP_NAME?: string;
  BETTER_AUTH_SECRET?: string;
  DEV_PROVISION_KEY?: string;
  LOG_LEVEL?: string;
  PUBLIC_APP_URL?: string;
  RESOURCE_NAMESPACE?: string;
  TURNSTILE_MODE?: string;
  TURNSTILE_SECRET_KEY?: string;
}

export class ConfigurationError extends Error {
  readonly code = 'CONFIGURATION_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

const environments: readonly AppEnvironment[] = ['local', 'staging', 'production', 'demo'];
const logLevels: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

function required(input: RuntimeConfigInput, key: keyof RuntimeConfigInput): string {
  const value = input[key]?.trim();

  if (!value) {
    throw new ConfigurationError(`${key} is required`);
  }

  return value;
}

function parseEnvironment(value: string): AppEnvironment {
  if (!environments.includes(value as AppEnvironment)) {
    throw new ConfigurationError(`APP_ENV must be one of: ${environments.join(', ')}`);
  }

  return value as AppEnvironment;
}

function parseLogLevel(value: string): LogLevel {
  if (!logLevels.includes(value as LogLevel)) {
    throw new ConfigurationError(`LOG_LEVEL must be one of: ${logLevels.join(', ')}`);
  }

  return value as LogLevel;
}

function parsePublicUrl(value: string, environment: AppEnvironment): URL {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new ConfigurationError('PUBLIC_APP_URL must be an absolute URL');
  }

  // Local runs on this machine only; staging and production need HTTPS on your own domain
  // (or a *.workers.dev address while you are still testing).
  const validHost =
    environment === 'local'
      ? ['localhost', '127.0.0.1'].includes(url.hostname)
      : url.protocol === 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname);

  if (!validHost) {
    throw new ConfigurationError(`PUBLIC_APP_URL does not match APP_ENV=${environment}`);
  }

  return url;
}

export function parseRuntimeConfig(input: RuntimeConfigInput): RuntimeConfig {
  const environment = parseEnvironment(required(input, 'APP_ENV'));
  const passwordOnly = input.AUTH_PASSWORD_ONLY_ENABLED ?? 'false';
  if (!['true', 'false'].includes(passwordOnly)) {
    throw new ConfigurationError('AUTH_PASSWORD_ONLY_ENABLED must be true or false');
  }
  const freeRegistration = input.FREE_REGISTRATION_ENABLED ?? 'false';
  const mailSend = input.MAIL_SEND_ENABLED ?? 'false';
  if (!['true', 'false'].includes(freeRegistration))
    throw new ConfigurationError('FREE_REGISTRATION_ENABLED must be true or false');
  if (!['true', 'false'].includes(mailSend))
    throw new ConfigurationError('MAIL_SEND_ENABLED must be true or false');
  if (freeRegistration === 'true' && mailSend !== 'true')
    throw new ConfigurationError('Free registration requires outbound email');
  if (freeRegistration === 'true') {
    if (
      !/^re_[a-zA-Z0-9_-]+$/.test(input.RESEND_API_KEY ?? '') ||
      !/^[^\r\n]+@[^\r\n]+$/.test(input.MAIL_FROM ?? '')
    )
      throw new ConfigurationError('Free registration requires a configured mail provider');
  }
  const googleOAuthEnabled = input.GOOGLE_OAUTH_ENABLED ?? 'false';
  const googleCredentialsStaged = input.GOOGLE_OAUTH_CREDENTIALS_STAGED ?? 'false';
  if (!['true', 'false'].includes(googleCredentialsStaged))
    throw new ConfigurationError('GOOGLE_OAUTH_CREDENTIALS_STAGED must be true or false');
  if (googleCredentialsStaged === 'true' && googleOAuthEnabled !== 'false')
    throw new ConfigurationError('Staged Google credentials cannot enable sign-in');
  if (!['true', 'false'].includes(googleOAuthEnabled))
    throw new ConfigurationError('GOOGLE_OAUTH_ENABLED must be true or false');
  const googleClientId = input.GOOGLE_CLIENT_ID?.trim();
  const googleClientSecret = input.GOOGLE_CLIENT_SECRET?.trim();
  const googleConfigured = Boolean(googleClientId || googleClientSecret);
  if (googleOAuthEnabled === 'true' || googleCredentialsStaged === 'true') {
    if (!googleClientId || !googleClientSecret)
      throw new ConfigurationError('Google OAuth requires both server-side credentials');
  } else if (googleConfigured) {
    throw new ConfigurationError('Google OAuth credentials require GOOGLE_OAUTH_ENABLED=true');
  }
  // Every environment gets its own namespace (e.g. myshop-staging, myshop-production) so that
  // a staging Worker can never be pointed at production data by mistake.
  const resourceNamespace = required(input, 'RESOURCE_NAMESPACE');
  if (
    !/^[a-z0-9][a-z0-9-]{1,60}$/.test(resourceNamespace) ||
    !resourceNamespace.endsWith(`-${environment}`)
  ) {
    throw new ConfigurationError(
      `RESOURCE_NAMESPACE must be lowercase and end with -${environment} for APP_ENV=${environment}`,
    );
  }

  const betterAuthSecret = required(input, 'BETTER_AUTH_SECRET');
  if (betterAuthSecret.length < 32) {
    throw new ConfigurationError('BETTER_AUTH_SECRET must contain at least 32 characters');
  }

  const turnstileMode = required(input, 'TURNSTILE_MODE');
  if (turnstileMode !== 'cloudflare' && turnstileMode !== 'test') {
    throw new ConfigurationError('TURNSTILE_MODE must be cloudflare or test');
  }
  if (environment !== 'local' && turnstileMode === 'test') {
    throw new ConfigurationError('TURNSTILE_MODE=test is restricted to APP_ENV=local');
  }

  const developmentProvisionKey = input.DEV_PROVISION_KEY?.trim();
  if (
    environment === 'local' &&
    (!developmentProvisionKey || developmentProvisionKey.length < 20)
  ) {
    throw new ConfigurationError('DEV_PROVISION_KEY must contain at least 20 characters in local');
  }
  if (environment !== 'local' && developmentProvisionKey) {
    throw new ConfigurationError('DEV_PROVISION_KEY must not be configured outside local');
  }

  return {
    passwordOnlyAuthentication: passwordOnly === 'true',
    freeRegistrationEnabled: freeRegistration === 'true',
    mailSendEnabled: mailSend === 'true',
    ...(googleOAuthEnabled === 'true' && googleClientId && googleClientSecret
      ? { googleOAuth: { clientId: googleClientId, clientSecret: googleClientSecret } }
      : {}),
    appName: required(input, 'APP_NAME'),
    betterAuthSecret,
    ...(developmentProvisionKey ? { developmentProvisionKey } : {}),
    environment,
    logLevel: parseLogLevel(required(input, 'LOG_LEVEL')),
    publicAppUrl: parsePublicUrl(required(input, 'PUBLIC_APP_URL'), environment),
    resourceNamespace,
    turnstileMode,
    turnstileSecretKey: required(input, 'TURNSTILE_SECRET_KEY'),
  };
}
