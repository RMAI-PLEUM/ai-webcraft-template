import type { LogLevel } from '@lms/config';

export const REDACTED = '[REDACTED]';

type LogSink = (line: string) => void;
type LogFields = Record<string, unknown>;

const sensitiveKey =
  /authorization|cookie|password|secret|session.?token|activation.?token|reset.?token|turnstile|totp|backup.?code|recovery.?code|signed.?url|access.?key|private.?key|raw.?slip|^(?:body|request.?body|response.?body|raw.?body)$/i;
const emailKey = /(?:^|_)(?:email|email_address)$/i;
const sensitiveUrl = /(?:x-amz-signature|x-amz-credential|token|signature|secret)=/i;
const levelWeight: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export function maskEmail(value: string): string {
  const [localPart, domain] = value.split('@');

  if (!localPart || !domain) {
    return REDACTED;
  }

  return `${localPart.at(0) ?? '*'}***@${domain}`;
}

function sanitizeString(value: string): string {
  if (sensitiveUrl.test(value)) {
    return '[REDACTED_URL]';
  }

  return value.length > 2_048 ? `${value.slice(0, 2_048)}…[TRUNCATED]` : value;
}

export function redact(value: unknown, key = ''): unknown {
  if (sensitiveKey.test(key)) {
    return REDACTED;
  }

  if (typeof value === 'string') {
    if (emailKey.test(key)) {
      return maskEmail(value);
    }

    return sanitizeString(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redact(item));
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        redact(entryValue, entryKey),
      ]),
    );
  }

  return value;
}

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
}

export function createLogger(
  minimumLevel: LogLevel,
  baseFields: LogFields,
  sink: LogSink = console.log,
): Logger {
  const write = (level: LogLevel, event: string, fields: LogFields = {}): void => {
    if (levelWeight[level] < levelWeight[minimumLevel]) {
      return;
    }

    sink(
      JSON.stringify(
        redact({
          timestamp: new Date().toISOString(),
          level,
          event,
          ...baseFields,
          ...fields,
        }),
      ),
    );
  };

  return {
    debug: (event, fields) => write('debug', event, fields),
    error: (event, fields) => write('error', event, fields),
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
  };
}
