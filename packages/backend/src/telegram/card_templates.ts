import { formatInr } from '@gwen/shared';
import { env } from '../config/env.js';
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

export function telegramAdminChatId(): string {
  return env.TELEGRAM_ADMIN_CHAT_ID;
}
