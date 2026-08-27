import { isFinancialIntentText, type PolicyType } from '@gwen/shared';

export type StacyDispatchAction = 'drop' | 'instant_alert' | 'auto_reply' | 'hitl';

export function topicAllowed(text: string, allowedTopics: string[]): boolean {
  if (allowedTopics.length === 0) return false;
  const lower = text.toLowerCase();
  return allowedTopics.some((topic) => topic.length > 0 && lower.includes(topic.toLowerCase()));
}

/**
 * W3 dispatch after the burst window closes.
 * Financial text (balance, statement, kitna baki, …) is HITL at any policy,
 * including AUTO_REPLY. Groups never auto-reply.
 */
export function decideStacyDispatch(input: {
  policyType: PolicyType;
  allowedTopics: string[];
  text: string;
  isGroup: boolean;
}): StacyDispatchAction {
  if (input.policyType === 'IGNORED') return 'drop';
  if (input.policyType === 'INSTANT_ALERT') return 'instant_alert';
  if (isFinancialIntentText(input.text)) return 'hitl';
  if (input.isGroup) return 'hitl';
  if (input.policyType === 'AUTO_REPLY' && topicAllowed(input.text, input.allowedTopics)) {
    return 'auto_reply';
  }
  return 'hitl';
}
