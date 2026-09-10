import {
  decideContactPolicyWrite,
  isFinancialIntentText,
  type PolicyType,
} from '@gwen/shared';

export const TRUST_MIN_SAMPLES_DEFAULT = 20;

export type TrustEvent = 'unmodified_approval' | 'human_edit' | 'human_rejection' | 'low_confidence';

export type TrustSnapshot = {
  knownContact: boolean;
  policyType: PolicyType;
  allowedTopics: string[];
  totalInteractions: number;
  unmodifiedApprovals: number;
  humanEdits: number;
  humanRejections: number;
  currentStreak: number;
};

export function applyTrustEvent(snapshot: TrustSnapshot, event: TrustEvent): TrustSnapshot {
  const next: TrustSnapshot = {
    ...snapshot,
    totalInteractions: snapshot.totalInteractions + 1,
    allowedTopics: [...snapshot.allowedTopics],
  };
  if (event === 'unmodified_approval') {
    next.unmodifiedApprovals += 1;
    next.currentStreak += 1;
    return next;
  }
  next.currentStreak = 0;
  if (event === 'human_edit') next.humanEdits += 1;
  if (event === 'human_rejection') next.humanRejections += 1;
  return next;
}

/** Demotion is immediate and does not wait for a human tap. */
export function shouldDemoteOnEvent(policyType: PolicyType, event: TrustEvent): boolean {
  if (policyType !== 'AUTO_REPLY') return false;
  return event === 'human_edit' || event === 'human_rejection' || event === 'low_confidence';
}

/**
 * Suggestion only. Never flips AUTO_REPLY by itself.
 * INSTANT_ALERT / IGNORED / unknown numbers / financial topics are ineligible.
 */
export function shouldSuggestPromote(
  snapshot: TrustSnapshot,
  minSamples = TRUST_MIN_SAMPLES_DEFAULT,
): boolean {
  if (!snapshot.knownContact) return false;
  if (snapshot.policyType !== 'HITL_APPROVAL') return false;
  if (snapshot.totalInteractions < minSamples) return false;
  if (snapshot.currentStreak < minSamples) return false;
  if (snapshot.unmodifiedApprovals < minSamples) return false;
  if (snapshot.humanEdits > 0 || snapshot.humanRejections > 0) return false;
  if (snapshot.allowedTopics.length === 0) return false;
  if (snapshot.allowedTopics.some((topic) => isFinancialIntentText(topic))) return false;
  const write = decideContactPolicyWrite({
    policyType: 'AUTO_REPLY',
    allowedTopics: snapshot.allowedTopics,
  });
  return write.ok;
}

/**
 * Apply an intervention, then decide demote vs suggest.
 * Suggestion never writes AUTO_REPLY. Demotion does not wait for a tap.
 */
export function decideTrustFollowUp(
  snapshot: TrustSnapshot,
  event: TrustEvent,
  minSamples = TRUST_MIN_SAMPLES_DEFAULT,
): { next: TrustSnapshot; demote: boolean; suggestPromote: boolean } {
  const next = applyTrustEvent(snapshot, event);
  const demote = shouldDemoteOnEvent(snapshot.policyType, event);
  const after: TrustSnapshot = demote ? { ...next, policyType: 'HITL_APPROVAL' } : next;
  return {
    next: after,
    demote,
    suggestPromote: shouldSuggestPromote(after, minSamples),
  };
}

export function decidePromoteTap(allowedTopics: string[]): { ok: true } | { ok: false; error: string } {
  return decideContactPolicyWrite({ policyType: 'AUTO_REPLY', allowedTopics });
}
