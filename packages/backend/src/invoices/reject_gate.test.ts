import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InvoiceRejectRequestSchema } from '@gwen/shared';
import { decideInvoiceReject } from './reject_gate.js';

describe('decideInvoiceReject', () => {
  it('requires expectedUpdatedAt on the request', () => {
    const parsed = InvoiceRejectRequestSchema.safeParse({});
    assert.equal(parsed.success, false);
    const ok = InvoiceRejectRequestSchema.parse({
      expectedUpdatedAt: '2026-08-27T12:00:00.000Z',
    });
    assert.equal(ok.expectedUpdatedAt.length > 0, true);
  });

  it('refuses a missing row and a non-pending status', () => {
    assert.equal(decideInvoiceReject({ status: undefined }).ok, false);
    const expired = decideInvoiceReject({ status: 'expired' });
    assert.equal(expired.ok, false);
    if (!expired.ok) assert.equal(expired.status, 409);
    const approved = decideInvoiceReject({ status: 'approved' });
    assert.equal(approved.ok, false);
  });

  it('allows pending only', () => {
    assert.equal(decideInvoiceReject({ status: 'pending' }).ok, true);
  });
});
