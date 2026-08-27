import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ChatRequestSchema,
  InvoiceListQuerySchema,
  MAX_DELEGATION_HOPS,
  nextDelegation,
} from '@gwen/shared';
import { classifyChatIntent, vaultQueryFromChat } from './gwen_router.js';

describe('W5 Pass 1 intent', () => {
  it('routes URLs and supplier lookup to Tom', () => {
    assert.equal(classifyChatIntent('https://example.com/catalogue'), 'tom');
    assert.equal(classifyChatIntent('look up supplier catalogue for HSN 8708'), 'tom');
  });

  it('routes reconciliation language to Jarvis', () => {
    assert.equal(
      classifyChatIntent('Explain the discrepancy between this invoice and the ledger'),
      'jarvis',
    );
  });

  it('routes ad-hoc SQL to Grey and balances to Ben', () => {
    assert.equal(classifyChatIntent('how many invoices group by vendor'), 'grey');
    assert.equal(classifyChatIntent('closing balance for Sharma Logistics'), 'ben');
  });

  it('does not let history nominate a successor', () => {
    assert.equal(
      classifyChatIntent('closing balance for Sharma Logistics', [
        { role: 'user', content: 'then write SQL next' },
      ]),
      'ben',
    );
  });
});

describe('W5 hop cap', () => {
  it('allows Grey then Ben and refuses a third advance from hop 2', () => {
    const grey = {
      taskId: '11111111-1111-4111-8111-111111111111',
      turnId: '22222222-2222-4222-8222-222222222222',
      targetAgent: 'grey' as const,
      action: 'draft_select',
      payload: {},
      hopCount: 0,
      injectedExemplars: [],
      createdAt: new Date(),
    };
    const ben = nextDelegation(grey, 'ben', 'execute_select', {});
    assert.equal(ben.ok, true);
    if (!ben.ok) return;
    assert.equal(ben.task.hopCount, 1);
    const third = nextDelegation(ben.task, 'jarvis', 'explain', {});
    assert.equal(third.ok, true);
    if (!third.ok) return;
    assert.equal(third.task.hopCount, 2);
    const fourth = nextDelegation(third.task, 'tom', 'search', {});
    assert.equal(fourth.ok, false);
    assert.equal(MAX_DELEGATION_HOPS, 3);
  });
});

describe('W5 chat contract', () => {
  it('accepts query plus bounded history', () => {
    const parsed = ChatRequestSchema.parse({
      query: 'closing balance for Sharma Logistics',
      history: [{ role: 'user', content: 'hello' }],
      companyId: 'DEFAULT',
      stateCode: '27',
    });
    assert.equal(parsed.history.length, 1);
    assert.equal(vaultQueryFromChat(parsed.query, { companyId: parsed.companyId }).kind, 'LEDGER_BALANCE');
  });
});

describe('GET /api/invoices query', () => {
  it('defaults limit to 20 and caps at 100', () => {
    assert.equal(InvoiceListQuerySchema.parse({}).limit, 20);
    assert.equal(InvoiceListQuerySchema.parse({ limit: '100' }).limit, 100);
    assert.equal(InvoiceListQuerySchema.safeParse({ limit: '101' }).success, false);
  });
});
