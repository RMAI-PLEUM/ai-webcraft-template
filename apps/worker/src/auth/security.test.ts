import { describe, expect, it } from 'vitest';

import type { RuntimeConfig } from '@lms/config';

import {
  createTurnstileVerifier,
  generateInviteToken,
  generateOpaqueToken,
  sealCommunicationPayload,
  openCommunicationPayload,
  sha256,
} from './security';

const localConfig: RuntimeConfig = {
  appName: 'Test',
  betterAuthSecret: 'test-secret-that-is-longer-than-thirty-two-characters',
  developmentProvisionKey: 'test-provision-key-long',
  environment: 'local',
  logLevel: 'error',
  publicAppUrl: new URL('http://localhost:5173'),
  resourceNamespace: 'course-shop-local',
  turnstileMode: 'test',
  turnstileSecretKey: 'test',
};

describe('authentication security primitives', () => {
  it('generates high-entropy URL-safe opaque tokens', () => {
    const first = generateOpaqueToken();
    const second = generateOpaqueToken();
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).not.toBe(first);
  });

  it('generates compact 128-bit URL-safe invitation tokens', () => {
    const first = generateInviteToken();
    const second = generateInviteToken();
    expect(first).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(second).not.toBe(first);
  });

  it('hashes tokens deterministically without retaining the raw value', async () => {
    const raw = 'raw-activation-token';
    const hash = await sha256(raw);
    expect(hash).toHaveLength(64);
    expect(hash).not.toContain(raw);
    await expect(sha256(raw)).resolves.toBe(hash);
  });

  it('encrypts durable communication payloads', async () => {
    const raw = 'https://example.invalid/reset?token=do-not-store-plaintext';
    const sealed = await sealCommunicationPayload(raw, localConfig.betterAuthSecret);
    expect(sealed).not.toContain(raw);
    expect(sealed.split('.')).toHaveLength(2);
    await expect(openCommunicationPayload(sealed, localConfig.betterAuthSecret)).resolves.toBe(raw);
    await expect(openCommunicationPayload(sealed, 'wrong-secret')).rejects.toThrow(
      'COMMUNICATION_PAYLOAD_INVALID',
    );
    await expect(
      openCommunicationPayload(`${sealed}.extra`, localConfig.betterAuthSecret),
    ).rejects.toThrow('COMMUNICATION_PAYLOAD_INVALID');
  });

  it('uses an explicit local-only Turnstile adapter', async () => {
    const verifier = createTurnstileVerifier(localConfig);
    await expect(verifier.verify('local-turnstile-pass')).resolves.toBe(true);
    await expect(verifier.verify('wrong')).resolves.toBe(false);
  });
});
