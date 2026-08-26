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

    // 1. Authenticate the webhook source. Unconditional — a dev-only bypass here
    // becomes a production hole the moment NODE_ENV is set wrong.
    const secretToken = request.headers['x-telegram-bot-api-secret-token'];
    if (secretToken !== env.TELEGRAM_WEBHOOK_SECRET) {
      return reply.status(403).send({ error: 'Unauthorized webhook source' });
    }

    // ==========================================
    // A. HANDLE INLINE BUTTON APPROVALS
    // ==========================================
    if (update.callback_query) {
      const callback = update.callback_query;
      const [action, targetId] = (callback.data as string).split(':');
      const chatId = callback.message.chat.id;
      const messageId = callback.message.message_id;

      // 2. Identify the human who tapped. Checking chat_id alone is not enough:
      // in a group chat every member shares the admin chat id, so any member
      // could approve a payable. Resolve the sender to a users row instead.
      const actor = await verifyTelegramActor(request, reply);
      if (!actor) return; // verifyTelegramActor already sent the error response

      if (actor.role !== 'admin') {
        await answerCallback(callback.id, 'Only an admin can approve or reject.');
        return reply.send({ ok: true });
      }

      if (action !== 'APPROVE' && action !== 'REJECT') {
        return reply.send({ ok: true });
      }

      const nextStatus = action === 'APPROVE' ? 'approved' : 'rejected';

      // 3. Only 'pending' may transition. The WHERE clause is the guard: a stale
      // card tapped twice, or tapped after the 24h sweep, updates zero rows
      // rather than resurrecting an expired or already-exported invoice.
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

      // Approve stores the record. It does NOT queue a Tally export — that is a
      // separate, explicit admin action in the PWA (W2).
      const confirmation =
        action === 'APPROVE'
          ? `✅ *Invoice Approved & Stored in ERP Database*\n\n_Awaiting manual Tally batch export._`
          : `❌ *Invoice Rejected*`;

      await updateTelegramMessage(chatId, messageId, confirmation);
      return reply.send({ ok: true });
    }

    // ==========================================
    // B. HANDLE INBOUND PHOTOS (Handwritten Receipts)
    // ==========================================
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