import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateGreySql } from './parser.js';

describe('validateGreySql', () => {
  it('accepts a single allowlisted SELECT and appends LIMIT when missing', () => {
    const result = validateGreySql('SELECT id FROM invoices');
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.match(result.sql, /LIMIT/i);
    }
  });

  it('rejects INSERT', () => {
    const result = validateGreySql("INSERT INTO invoices (vendor_name) VALUES ('x')");
    assert.equal(result.ok, false);
  });

  it('rejects users', () => {
    const result = validateGreySql('SELECT email FROM users');
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /users/);
  });

  it('rejects outbox_events', () => {
    const result = validateGreySql('SELECT payload FROM outbox_events');
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /outbox_events|allowlist/i);
  });

  it('rejects intent_embeddings', () => {
    const result = validateGreySql('SELECT embedding FROM intent_embeddings');
    assert.equal(result.ok, false);
  });

  it('rejects library_chunks', () => {
    const result = validateGreySql('SELECT embedding FROM library_chunks');
    assert.equal(result.ok, false);
  });

  it('rejects library_documents', () => {
    const result = validateGreySql('SELECT title FROM library_documents');
    assert.equal(result.ok, false);
  });

  it('rejects CROSS JOIN', () => {
    const result = validateGreySql(
      'SELECT invoices.id FROM invoices CROSS JOIN knowledge_ledgers',
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /CROSS JOIN/i);
  });

  it('rejects implicit comma joins', () => {
    const result = validateGreySql('SELECT invoices.id FROM invoices, knowledge_ledgers');
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /comma/i);
  });

  it('rejects comments', () => {
    const result = validateGreySql('SELECT id FROM invoices -- drop');
    assert.equal(result.ok, false);
  });

  it('rejects multiple statements', () => {
    const result = validateGreySql('SELECT id FROM invoices; SELECT guid FROM knowledge_ledgers');
    assert.equal(result.ok, false);
  });
});
