import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { env } from '../config/env.js';
import { pwaOrigin, signMagicLink } from './magic_link.js';

describe('pwaOrigin', () => {
  it('uses PWA_ORIGIN, not the first CORS_ORIGIN entry', () => {
    assert.equal(pwaOrigin(), env.PWA_ORIGIN.replace(/\/$/, ''));
    const corsFirst = env.CORS_ORIGIN.split(',')[0]?.trim();
    if (corsFirst && corsFirst !== env.PWA_ORIGIN.replace(/\/$/, '')) {
      assert.notEqual(pwaOrigin(), corsFirst);
    }
  });
});

describe('signMagicLink', () => {
  it('issues a 15-minute token with jti and targetInvoiceId', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signMagicLink({
      sub: '5f60791c-55a0-41ed-9a33-80b163a42f2e',
      role: 'admin',
      targetInvoiceId: '045f0ec3-b639-460b-aef2-8c2686708d0c',
    });
    const [, payloadB64] = token.split('.');
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      jti: string;
      exp: number;
      targetInvoiceId: string;
    };
    assert.equal(payload.targetInvoiceId, '045f0ec3-b639-460b-aef2-8c2686708d0c');
    assert.match(payload.jti, /^[0-9a-f-]{36}$/);
    assert.ok(payload.exp - now <= 15 * 60);
    assert.ok(payload.exp - now >= 14 * 60);
  });
});
