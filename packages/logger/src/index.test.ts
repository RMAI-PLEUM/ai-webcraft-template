import { describe, expect, it } from 'vitest';

import { REDACTED, createLogger, maskEmail, redact } from './index';

describe('redact', () => {
  it('redacts forbidden fields recursively', () => {
    expect(
      redact({
        authorization: 'Bearer secret',
        nested: {
          backupCode: 'single-use-code',
          password: 'not-for-logs',
          request_id: 'req-1',
        },
      }),
    ).toEqual({
      authorization: REDACTED,
      nested: {
        backupCode: REDACTED,
        password: REDACTED,
        request_id: 'req-1',
      },
    });
  });

  it('redacts every Phase 2 authentication secret class', () => {
    expect(
      redact({
        activationToken: 'activation',
        backupCodes: ['backup'],
        resetToken: 'reset',
        sessionCookie: 'cookie',
        totpCode: '123456',
        turnstileToken: 'challenge',
      }),
    ).toEqual({
      activationToken: REDACTED,
      backupCodes: REDACTED,
      resetToken: REDACTED,
      sessionCookie: REDACTED,
      totpCode: REDACTED,
      turnstileToken: REDACTED,
    });
  });

  it('redacts signed URLs as a whole', () => {
    expect(redact('https://example.com/video.mp4?X-Amz-Signature=secret')).toBe('[REDACTED_URL]');
  });

  it('does not log full bodies and masks email fields', () => {
    expect(
      redact({
        email: 'person@example.com',
        requestBody: { personalData: 'must-not-appear' },
        response_body: 'must-not-appear',
      }),
    ).toEqual({
      email: 'p***@example.com',
      requestBody: REDACTED,
      response_body: REDACTED,
    });
  });
});

describe('createLogger', () => {
  it('writes structured JSON at or above the configured level', () => {
    const lines: string[] = [];
    const logger = createLogger('info', { service: 'test' }, (line) => lines.push(line));

    logger.debug('ignored');
    logger.info('request.completed', { request_id: 'req-1', session_token: 'secret' });

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
      event: 'request.completed',
      level: 'info',
      request_id: 'req-1',
      service: 'test',
      session_token: REDACTED,
    });
  });
});

describe('maskEmail', () => {
  it('keeps only a minimal support-safe representation', () => {
    expect(maskEmail('person@example.com')).toBe('p***@example.com');
  });
});
