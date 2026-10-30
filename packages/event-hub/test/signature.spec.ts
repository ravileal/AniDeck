import { signPayload } from '@ravileal/event-hub';
import { describe, expect, it } from 'vitest';
import { verifyDelivery } from '../src/signature.js';

const secret = 'subscriber-secret';
const body = '{"event":"torrent-done","hash":"abc","download_id":"d-1"}';

describe('verifyDelivery', () => {
  it('accepts a signature computed over the exact raw body', () => {
    expect(verifyDelivery(secret, body, signPayload(secret, body))).toBe(true);
  });

  it('accepts a Buffer raw body signed byte for byte', () => {
    const raw = Buffer.from(body);
    expect(verifyDelivery(secret, raw, signPayload(secret, raw))).toBe(true);
  });

  it('rejects a tampered body (HMAC requirement)', () => {
    const signature = signPayload(secret, body);
    const tampered = body.replace('d-1', 'd-2');

    expect(verifyDelivery(secret, tampered, signature)).toBe(false);
  });

  it('rejects a missing signature while a secret is configured', () => {
    expect(verifyDelivery(secret, body, undefined)).toBe(false);
    expect(verifyDelivery(secret, body, null)).toBe(false);
  });

  it('rejects a malformed signature header', () => {
    expect(verifyDelivery(secret, body, 'not-a-signature')).toBe(false);
    expect(verifyDelivery(secret, body, 'sha256=zzzz')).toBe(false);
  });

  it('rejects any delivery when the secret is set but the raw body is unavailable', () => {
    expect(verifyDelivery(secret, undefined, signPayload(secret, body))).toBe(false);
  });

  it('disables verification when the secret is empty', () => {
    expect(verifyDelivery('', body, undefined)).toBe(true);
    expect(verifyDelivery('', undefined, 'garbage')).toBe(true);
  });
});
