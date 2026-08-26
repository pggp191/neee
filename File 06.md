# Architecture Plan — File 06 of 13: Telegram Bot & Human-in-the-Loop (HITL) Engine

This file defines the **Telegram Webhook Controller**, **Interactive Approval Card Generators**, **Photo/Document Intake Handler**, and **Magic Deep-Link Token Provider** for seamless handoff to the React PWA.

  

### 1. Magic Deep-Link Token Generator (`packages/backend/src/utils/magic_link.ts`)

Generates a short-lived (15-minute) signed JWT embedded in Telegram buttons so you can jump directly from Telegram into the PWA's invoice editor without a manual login step.

  

TypeScript

```
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import type { MagicLinkJwtPayload, UserRole } from '@gwen/shared';

export class MagicLinkService {
  /**
   * Creates a signed JWT for direct PWA invoice editing.
   * `sub` is users.id (UUID), never a Telegram chat id. `jti` is mandatory
   * from day one (MagicLinkJwtPayloadSchema); Redis revocation is deferred.
   */
  public static generateInvoiceEditToken(
    invoiceId: string,
    userId: string,
    role: UserRole
  ): string {
    const payload: MagicLinkJwtPayload = {
      sub: userId,
      role,
      targetInvoiceId: invoiceId,
      jti: randomUUID(),
      exp: Math.floor(Date.now() / 1000) + 15 * 60,
    };

    return jwt.sign(payload, env.JWT_SECRET);
  }

  public static buildPwaEditUrl(invoiceId: string, userId: string, role: UserRole): string {
    const token = this.generateInvoiceEditToken(invoiceId, userId, role);
    const baseUrl = env.CORS_ORIGIN.split(',')[0] || 'http://127.0.0.1:4173';
    return `${baseUrl}/invoices/${invoiceId}?token=${token}`;
  }
}
```

### 2. Telegram Card Templating Engine (`packages/backend/src/telegram/card_templates.ts`)

Builds formatted Markdown messages and inline button layouts for both document approvals and WhatsApp message evaluations.

  

TypeScript

```
import type { ExtractedInvoice, UserRole } from '@gwen/shared';
import { formatInr } from '@gwen/shared';
import { MagicLinkService } from '../utils/magic_link.js';

export class TelegramCardTemplates {
  /**
   * Formats an Extracted Invoice into an interactive approval card.
   * Approve sets status='approved' only. It does not post to Tally.
   */
  public static renderInvoiceCard(
    invoiceId: string,
    data: ExtractedInvoice,
    overallConfidence: number,
    editorUserId: string,
    editorRole: UserRole
  ) {
    const confidenceBadge = overallConfidence >= 0.85 ? '🟢 High' : overallConfidence >= 0.70 ? '🟡 Medium' : '🔴 Low';

    const warnings: string[] = [];
    if (data.vendorName.confidence < 0.8) {
      warnings.push(`⚠️ Vendor Name: ${data.vendorName.value} (${Math.round(data.vendorName.confidence * 100)}%)`);
    }
    if (data.totalAmount.confidence < 0.8) {
      warnings.push(`⚠️ Total Amount: ${formatInr(data.totalAmount.value)} (${Math.round(data.totalAmount.confidence * 100)}%)`);
    }

    const warningSection = warnings.length > 0 ? `\n*Review Required:*\n${warnings.join('\n')}\n` : '';

    const text = `🧾 *New Invoice Extracted*\n\n` +
      `*Vendor:* ${data.vendorName.value}\n` +
      `*Invoice No:* ${data.invoiceNumber?.value || 'N/A'}\n` +
      `*Date:* ${data.invoiceDate.value}\n` +
      `*Total Amount:* ${formatInr(data.totalAmount.value)}\n` +
      `*Confidence:* ${confidenceBadge} (${Math.round(overallConfidence * 100)}%)\n` +
      warningSection +
      `\n_Choose an action:_`;

    const pwaUrl = MagicLinkService.buildPwaEditUrl(invoiceId, editorUserId, editorRole);

    const inlineKeyboard = {
      inline_keyboard: [
        [
          { text: '✅ Approve', callback_data: `APPROVE:${invoiceId}` },
          { text: '❌ Reject', callback_data: `REJECT:${invoiceId}` },
        ],
        [
          { text: '✏️ Edit in PWA', url: pwaUrl },
        ],
      ],
    };

    return { text, reply_markup: inlineKeyboard };
  }

  /**
   * Formats an Inbound WhatsApp message requiring human confirmation.
   */
  public static renderWhatsAppCard(actionId: string, senderPhone: string, contactName: string, messageText: string, draftReply: string) {
    const text = `💬 *Inbound WhatsApp Action*\n\n` +
      `*From:* ${contactName} (\`${senderPhone}\`)\n` +
      `*Received:* "${messageText}"\n\n` +
      `*Proposed Reply:*\n_${draftReply}_\n\n` +
      `_Dispatch this reply?_`;

    const inlineKeyboard = {
      inline_keyboard: [
        [
          { text: '📤 Send Reply', callback_data: `WA_SEND:${actionId}` },
          { text: '🚫 Discard', callback_data: `WA_DISCARD:${actionId}` },
        ],
      ],
    };

    return { text, reply_markup: inlineKeyboard };
  }
}
```

### 3. Telegram Webhook Controller (`packages/backend/src/webhooks/telegram.ts`)

Canonical draft: `packages/backend/src/webhooks/telegram.ts.md`. Copy that file, not an older
sample. Non-negotiable: webhook secret is unconditional; `verifyTelegramActor()` (not `chat_id`);
`WHERE id = $1 AND status = 'pending'`; `updated_at = NOW()` from Postgres; Approve does **not**
enqueue Tally. PWA PATCH/POST also guards `updated_at` (File 04.md).

TypeScript

```
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { invoices, auditLogs } from '../db/schema.js';
import { and, eq, sql } from 'drizzle-orm';
import { verifyTelegramActor } from '../middleware/rbac.js';
import { StarkVisionAgent } from '../agents/stark_vision.js';
import { createInvoiceAndOutboxEvent } from '../outbox/producer.js';
import fs from 'fs/promises';
import path from 'path';

export async function telegramWebhookRoutes(fastify: FastifyInstance) {
  fastify.post('/webhooks/telegram', async (request: FastifyRequest, reply: FastifyReply) => {
    const update = request.body as any;

    const secretToken = request.headers['x-telegram-bot-api-secret-token'];
    if (secretToken !== env.TELEGRAM_WEBHOOK_SECRET) {
      return reply.status(403).send({ error: 'Unauthorized webhook source' });
    }

    if (update.callback_query) {
      const callback = update.callback_query;
      const [action, targetId] = (callback.data as string).split(':');
      const chatId = callback.message.chat.id;
      const messageId = callback.message.message_id;

      const actor = await verifyTelegramActor(request, reply);
      if (!actor) return;

      if (actor.role !== 'admin') {
        await answerCallback(callback.id, 'Only an admin can approve or reject.');
        return reply.send({ ok: true });
      }

      if (action !== 'APPROVE' && action !== 'REJECT') {
        return reply.send({ ok: true });
      }

      const nextStatus = action === 'APPROVE' ? 'approved' : 'rejected';

      const updated = await db
        .update(invoices)
        .set({ status: nextStatus, updatedAt: sql`NOW()` })
        .where(and(eq(invoices.id, targetId), eq(invoices.status, 'pending')))
        .returning({ id: invoices.id });

      if (updated.length === 0) {
        await answerCallback(callback.id, 'This document is no longer pending.');
        await updateTelegramMessage(
          chatId,
          messageId,
          '⚠️ *No longer actionable*\n\n_This document was already handled or has expired._'
        );
        return reply.send({ ok: true });
      }

      await db.insert(auditLogs).values({
        action: action === 'APPROVE' ? 'HITL_APPROVED' : 'HITL_REJECTED',
        actor: `USER:${actor.userId}`,
        entityId: targetId,
        metadata: { channel: 'telegram', telegramUserId: callback.from.id },
      });

      const confirmation =
        action === 'APPROVE'
          ? `✅ *Invoice Approved & Stored in ERP Database*\n\n_Awaiting manual Tally batch export._`
          : `❌ *Invoice Rejected*`;

      await updateTelegramMessage(chatId, messageId, confirmation);
      return reply.send({ ok: true });
    }

    if (update.message && update.message.photo) {
      const photos = update.message.photo;
      const bestPhoto = photos[photos.length - 1];
      const fileId = bestPhoto.file_id;
      const chatId = update.message.chat.id;

      const fileMetaRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${fileId}`);
      const fileMeta = (await fileMetaRes.json()) as any;

      if (fileMeta.ok) {
        const filePath = fileMeta.result.file_path;
        const downloadUrl = `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`;

        const localFileName = `tg_${Date.now()}_${path.basename(filePath)}`;
        const localSavePath = path.join(env.MEDIA_STORAGE_PATH, localFileName);

        const imgBuffer = await (await fetch(downloadUrl)).arrayBuffer();
        await fs.writeFile(localSavePath, Buffer.from(imgBuffer));

        await sendTelegramQuickReply(chatId, '🔍 *Stark is analyzing the document...*');

        // Save the ORIGINAL. Stark.parseDocument runs ImagePreprocessor.normaliseForOcr()
        // on a buffer (File 13 §1 / File 05) and never overwrites this path —
        // model_training_dataset.image_path still points at it.
        const { extractedData, overallConfidence } = await StarkVisionAgent.parseDocument(localSavePath);

        await createInvoiceAndOutboxEvent({
          source: 'telegram',
          imagePath: localSavePath,
          extractedData,
          overallConfidence,
        });
      }

      return reply.send({ ok: true });
    }

    return reply.send({ ok: true });
  });
}

async function updateTelegramMessage(chatId: number | string, messageId: number, newText: string) {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/editMessageText`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      message_id: messageId,
      text: newText,
      parse_mode: 'Markdown',
    }),
  });
}

async function answerCallback(callbackQueryId: string, text: string) {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text, show_alert: true }),
  });
}

async function sendTelegramQuickReply(chatId: number | string, text: string) {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'Markdown' }),
  });
}
```

File 06 implements the Telegram-based HITL interface, image intake from Android, and short-lived magic links.

  

Whenever you are ready, say **"continue"** to proceed to the final planning document: **File 07: React + Ant Design PWA (Camera Scanner & Ledger Views)**.