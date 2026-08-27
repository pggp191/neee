import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeInvoiceCursor, encodeInvoiceCursor } from './list.js';

describe('invoice list cursor', () => {
  it('round-trips createdAt and id', () => {
    const row = {
      createdAt: new Date('2026-08-27T06:00:00.000Z'),
      id: '045f0ec3-b639-460b-aef2-8c2686708d0c',
    };
    const encoded = encodeInvoiceCursor(row);
    const decoded = decodeInvoiceCursor(encoded);
    assert.ok(decoded);
    assert.equal(decoded.id, row.id);
    assert.equal(decoded.createdAt.toISOString(), row.createdAt.toISOString());
  });

  it('rejects garbage', () => {
    assert.equal(decodeInvoiceCursor('not-a-cursor'), null);
    assert.equal(decodeInvoiceCursor(Buffer.from('no-tab-here').toString('base64url')), null);
  });
});
