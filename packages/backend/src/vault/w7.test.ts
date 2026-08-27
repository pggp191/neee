import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  VaultQuerySchema,
  vaultPass2RowCount,
  vaultQueryFieldError,
  vaultQueryForbiddenForRole,
} from '@gwen/shared';

describe('W7 vault query contract', () => {
  it('requires ledgerName for a balance and never treats a phone as a ledger', () => {
    const missing = VaultQuerySchema.parse({ kind: 'LEDGER_BALANCE' });
    assert.equal(vaultQueryFieldError(missing), 'ledgerName is required');
    const ok = VaultQuerySchema.parse({
      kind: 'LEDGER_BALANCE',
      ledgerName: 'Purchase Account',
      companyId: 'DEFAULT',
      stateCode: '27',
    });
    assert.equal(vaultQueryFieldError(ok), null);
  });

  it('requires invoiceId for status and phoneNumber for a policy lookup', () => {
    assert.equal(
      vaultQueryFieldError(VaultQuerySchema.parse({ kind: 'INVOICE_STATUS' })),
      'invoiceId is required',
    );
    assert.equal(
      vaultQueryFieldError(VaultQuerySchema.parse({ kind: 'CONTACT_POLICY' })),
      'phoneNumber is required',
    );
  });

  it('blocks clerks from ledger balances and approved totals', () => {
    assert.equal(vaultQueryForbiddenForRole('LEDGER_BALANCE', 'clerk') !== null, true);
    assert.equal(vaultQueryForbiddenForRole('APPROVED_TOTALS', 'clerk') !== null, true);
    assert.equal(vaultQueryForbiddenForRole('INVOICE_STATUS', 'clerk'), null);
    assert.equal(vaultQueryForbiddenForRole('LEDGER_BALANCE', 'admin'), null);
  });

  it('Pass 2 requires rowCount to match rows', () => {
    assert.equal(
      vaultPass2RowCount({
        kind: 'APPROVED_TOTALS',
        rows: [{ count: 2, totalAmount: 100 }],
        rowCount: 1,
        queriedAt: new Date(),
      }),
      true,
    );
    assert.equal(
      vaultPass2RowCount({
        kind: 'APPROVED_TOTALS',
        rows: [{ count: 2, totalAmount: 100 }],
        rowCount: 2,
        queriedAt: new Date(),
      }),
      false,
    );
  });
});
