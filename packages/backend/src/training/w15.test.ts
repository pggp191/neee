import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  TrainingUnverifiedListSchema,
  TrainingVerifyParamsSchema,
  TrainingVerifyResultSchema,
} from '@gwen/shared';
import { decideTrainingVerify } from './w15.js';

const editorId = '11111111-1111-4111-8111-111111111111';
const verifierId = '22222222-2222-4222-8222-222222222222';

describe('decideTrainingVerify (W15 dual-key)', () => {
  it('refuses a missing row', () => {
    const decision = decideTrainingVerify({ record: undefined, verifierUserId: verifierId });
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.status, 404);
  });

  it('refuses self-verification', () => {
    const decision = decideTrainingVerify({
      record: { editedByUserId: editorId, isVerifiedForTraining: false },
      verifierUserId: editorId,
    });
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.status, 403);
  });

  it('refuses an already-verified row', () => {
    const decision = decideTrainingVerify({
      record: { editedByUserId: editorId, isVerifiedForTraining: true },
      verifierUserId: verifierId,
    });
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.status, 409);
  });

  it('allows a different admin', () => {
    const decision = decideTrainingVerify({
      record: { editedByUserId: editorId, isVerifiedForTraining: false },
      verifierUserId: verifierId,
    });
    assert.equal(decision.ok, true);
  });
});

describe('W15 Zod contracts', () => {
  it('rejects a non-uuid verify id', () => {
    const parsed = TrainingVerifyParamsSchema.safeParse({ id: 'not-a-uuid' });
    assert.equal(parsed.success, false);
  });

  it('parses a verified result', () => {
    const parsed = TrainingVerifyResultSchema.parse({ status: 'verified', id: editorId });
    assert.equal(parsed.status, 'verified');
  });

  it('parses an unverified list row', () => {
    const rows = TrainingUnverifiedListSchema.parse([
      {
        id: editorId,
        invoiceId: verifierId,
        imagePath: './uploads/documents/doc_1.jpg',
        modelRawOutput: { vendorName: { value: 'Shrma', confidence: 0.4 } },
        humanCorrectedOutput: { vendorName: 'Sharma Logistics' },
        fieldDifferences: { vendorName: { old: 'Shrma', new: 'Sharma Logistics' } },
        editedByUserId: editorId,
        editedByEmail: 'clerk@gwen.local',
        editedByName: 'Clerk',
        createdAt: '2026-08-26T10:00:00.000Z',
      },
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.imagePath.includes('uploads/documents'), true);
  });
});
