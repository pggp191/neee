import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ChatRequestSchema,
  ChatResponseSchema,
  InvoiceListQuerySchema,
  MAX_DELEGATION_HOPS,
  nextDelegation,
} from '@gwen/shared';
import { classifyChatIntent, planChatHops, vaultQueryFromChat } from './gwen_router.js';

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

  it('keeps progress events on the chat response contract', () => {
    const parsed = ChatResponseSchema.parse({
      turnId: '11111111-1111-4111-8111-111111111111',
      query: 'closing balance for Sharma Logistics',
      intent: 'ben',
      specialist: 'ben',
      hopsUsed: 1,
      hopLimitReached: false,
      escalated: false,
      answer: 'No matching vault rows.',
    });
    assert.deepEqual(parsed.progress, []);
  });
});

describe('W5 compound hop plan', () => {
  it('plans Tom then Ben then Ferb within three hops', () => {
    const plan = planChatHops(
      'Look up market rates for TMT, compare with ledger history for Sharma Logistics, summarize in Hinglish',
      'admin',
    );
    assert.equal(plan.truncated, false);
    assert.equal(plan.primary, 'compound');
    assert.deepEqual(
      plan.hops.map((hop) => hop.agent),
      ['tom', 'ben', 'ferb'],
    );
  });

  it('escalates Tom then Grey then Ferb instead of returning a truncated chain', () => {
    const plan = planChatHops(
      'Look up supplier catalogue then write me a SQL of invoices and summarize in Hindi',
      'admin',
    );
    assert.equal(plan.truncated, true);
    assert.ok(plan.hops.length < 3);
    assert.equal(
      plan.hops.reduce((sum, hop) => sum + (hop.agent === 'grey' ? 2 : 1), 0) <= MAX_DELEGATION_HOPS,
      true,
    );
  });

  it('plans Tom then Phin for an admin library plus live-quote question', () => {
    const plan = planChatHops(
      'According to the book, as the linear curve what should this current stock behave in the future',
      'admin',
    );
    assert.equal(plan.truncated, false);
    assert.equal(plan.primary, 'compound');
    assert.deepEqual(
      plan.hops.map((hop) => hop.agent),
      ['tom', 'phin'],
    );
  });

  it('plans Phin only when the library question has no live-quote language', () => {
    const plan = planChatHops('from the textbook summarize the chapter headings', 'admin');
    assert.equal(plan.truncated, false);
    assert.equal(plan.primary, 'phin');
    assert.deepEqual(
      plan.hops.map((hop) => hop.agent),
      ['phin'],
    );
  });

  it('refuses library hops for clerks', () => {
    const plan = planChatHops('according to the book explain the linear curve', 'clerk');
    assert.equal(plan.hops.length, 0);
    assert.equal(plan.primary, 'compound');
  });

  it('refuses Grey hops for clerks', () => {
    const plan = planChatHops('how many invoices group by vendor', 'clerk');
    assert.equal(plan.hops.length, 0);
    assert.equal(plan.primary, 'grey');
  });

  it('refuses Jarvis hops for clerks', () => {
    const plan = planChatHops(
      'Explain the discrepancy between this invoice and the ledger',
      'clerk',
    );
    assert.equal(plan.hops.length, 0);
    assert.equal(plan.primary, 'jarvis');
  });
});

describe('GET /api/invoices query', () => {
  it('defaults limit to 20 and caps at 100', () => {
    assert.equal(InvoiceListQuerySchema.parse({}).limit, 20);
    assert.equal(InvoiceListQuerySchema.parse({ limit: '100' }).limit, 100);
    assert.equal(InvoiceListQuerySchema.safeParse({ limit: '101' }).success, false);
  });
});
