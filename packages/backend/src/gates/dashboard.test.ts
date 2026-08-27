import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shadowEvidenceMeetsGate } from '@gwen/shared';

describe('shadowEvidenceMeetsGate', () => {
  it('does not report accuracy or readiness with zero labelled rows', () => {
    const gate = shadowEvidenceMeetsGate({
      labelled: 0,
      correct: 0,
      required: 200,
      minAccuracy: 0.9,
      enabled: false,
    });
    assert.equal(gate.accuracy, null);
    assert.equal(gate.meets, false);
  });

  it('requires 200 labelled rows at the confidence floor and never auto-enables', () => {
    const short = shadowEvidenceMeetsGate({
      labelled: 199,
      correct: 199,
      required: 200,
      minAccuracy: 0.9,
      enabled: false,
    });
    assert.equal(short.meets, false);

    const ready = shadowEvidenceMeetsGate({
      labelled: 200,
      correct: 190,
      required: 200,
      minAccuracy: 0.9,
      enabled: false,
    });
    assert.equal(ready.accuracy, 0.95);
    assert.equal(ready.meets, true);

    const alreadyOn = shadowEvidenceMeetsGate({
      labelled: 200,
      correct: 190,
      required: 200,
      minAccuracy: 0.9,
      enabled: true,
    });
    assert.equal(alreadyOn.meets, false);
  });
});
