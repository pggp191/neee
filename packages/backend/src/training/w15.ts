/**
 * W15 dual-key gate. Workflow: W15. Owner: Fastify (not an LLM).
 * Contract: TrainingVerifyParamsSchema / TrainingVerifyResultSchema.
 *
 * Application check plus the SQL WHERE (ne edited_by) must both refuse
 * self-verification. This helper is the application half so tests do not
 * need Postgres.
 */
export type TrainingVerifyRecord = {
  editedByUserId: string;
  isVerifiedForTraining: boolean;
};

export type TrainingVerifyDecision =
  | { ok: true }
  | { ok: false; status: 403 | 404 | 409; error: string };

export function decideTrainingVerify(input: {
  record: TrainingVerifyRecord | undefined;
  verifierUserId: string;
}): TrainingVerifyDecision {
  if (!input.record) {
    return { ok: false, status: 404, error: 'Training record not found' };
  }
  if (input.record.isVerifiedForTraining) {
    return { ok: false, status: 409, error: 'Training record is already verified' };
  }
  if (input.record.editedByUserId === input.verifierUserId) {
    return {
      ok: false,
      status: 403,
      error: 'Self-verification forbidden: an admin cannot verify their own edits.',
    };
  }
  return { ok: true };
}
