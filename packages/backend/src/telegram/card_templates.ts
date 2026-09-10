import { formatInr } from '@gwen/shared';
import { escapeMarkdown } from './bot_api.js';
import { pwaOrigin, signMagicLink } from '../utils/magic_link.js';
import type { UserRole } from '@gwen/shared';

export type InlineButton = { text: string; callback_data?: string; url?: string };

export function buildInvoiceApprovalKeyboard(params: {
  invoiceId: string;
  editorUserId?: string;
  editorRole?: UserRole;
}): InlineButton[][] {
  const keyboard: InlineButton[][] = [
    [
      { text: '✅ Approve', callback_data: `APPROVE:${params.invoiceId}` },
      { text: '❌ Reject', callback_data: `REJECT:${params.invoiceId}` },
    ],
  ];
  if (params.editorUserId && params.editorRole) {
    const token = signMagicLink({
      sub: params.editorUserId,
      role: params.editorRole,
      targetInvoiceId: params.invoiceId,
    });
    keyboard.push([
      {
        text: '✏️ Edit in PWA',
        url: `${pwaOrigin()}/invoices/${params.invoiceId}?token=${token}`,
      },
    ]);
  }
  return keyboard;
}

export function buildInvoiceApprovalText(params: {
  vendorName: string;
  totalAmount: number;
  hasLowConfidenceFields: boolean;
  lowConfidenceFieldsList: string[];
}): string {
  const warning = params.hasLowConfidenceFields
    ? `\n⚠️ *Low Confidence:* ${escapeMarkdown(params.lowConfidenceFieldsList.join(', '))}`
    : '';
  return `🧾 *New Invoice Extracted*\n\n*Vendor:* ${escapeMarkdown(params.vendorName)}\n*Total:* ${formatInr(params.totalAmount)}${warning}\n\n_Please choose an action below:_`;
}

export function buildTrustPromoteKeyboard(policyId: string): InlineButton[][] {
  return [
    [
      { text: '✅ Promote', callback_data: `W13Y:${policyId}` },
      { text: '❌ Keep HITL', callback_data: `W13N:${policyId}` },
    ],
  ];
}

export function buildTrustPromoteText(params: {
  contactName: string;
  topics: string[];
}): string {
  const topics = params.topics.map((topic) => escapeMarkdown(topic)).join(', ');
  return `W13 suggest AUTO_REPLY for *${escapeMarkdown(params.contactName)}* on: ${topics}\n\n_A tap is required. This card never sends a balance._`;
}

/** Telegram Bot API limit for `callback_data`. `WA_SEND:` + UUID is 44 bytes. */
export const TELEGRAM_CALLBACK_DATA_MAX_BYTES = 64;

export function buildWhatsAppHitlKeyboard(actionId: string): InlineButton[][] {
  return [
    [
      { text: '📤 Send Reply', callback_data: `WA_SEND:${actionId}` },
      { text: '🚫 Discard', callback_data: `WA_DISCARD:${actionId}` },
    ],
  ];
}

export function buildWhatsAppHitlText(params: {
  contactName: string;
  recipientPhone: string;
  inboundText: string;
  draftReply: string;
}): string {
  const received = params.inboundText.trim() || '(media stubs only — W1 will follow)';
  return (
    `💬 *Inbound WhatsApp Action*\n\n` +
    `*From:* ${escapeMarkdown(params.contactName)} (\`${escapeMarkdown(params.recipientPhone)}\`)\n` +
    `*Received:* "${escapeMarkdown(received)}"\n\n` +
    `*Proposed Reply:*\n_${escapeMarkdown(params.draftReply)}_\n\n` +
    `_Dispatch this reply?_`
  );
}
