import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { invoices, auditLogs } from '../db/schema.js';
import { verifyTelegramActor } from '../middleware/rbac.js';
import { enqueueGwenJob } from '../queue/model_affinity.js';
import { answerCallbackQuery, editTelegramMessage, telegramBotToken } from '../telegram/bot_api.js';
import { prepareInvoiceApproval } from '../invoices/approve_gate.js';
import { afterInvoiceApproved } from '../memory/after_approve.js';

type TelegramUpdate = {
  callback_query?: {
    id: string;
    data?: string;
    from?: { id?: number };
    message?: { chat: { id: number }; message_id: number };
  };
  message?: {
    chat: { id: number };
    from?: { id?: number };
    photo?: Array<{ file_id: string }>;
    document?: { file_id: string; mime_type?: string };
  };
};

export async function telegramWebhookRoutes(fastify: FastifyInstance) {
  fastify.post('/webhooks/telegram', async (request: FastifyRequest, reply: FastifyReply) => {
    const secret = request.headers['x-telegram-bot-api-secret-token'];
    if (typeof secret !== 'string' || secret !== env.TELEGRAM_WEBHOOK_SECRET) {
      return reply.status(401).send({ error: 'Invalid webhook secret' });
    }

    const update = request.body as TelegramUpdate;

    if (update.callback_query) {
      const callback = update.callback_query;
      const [action, targetId] = (callback.data ?? '').split(':');
      const chatId = callback.message?.chat.id;
      const messageId = callback.message?.message_id;

      const actor = await verifyTelegramActor(request, reply);
      if (!actor) return;

      if (actor.role !== 'admin') {
        await answerCallbackQuery(callback.id, 'Only an admin can approve, reject, or dispatch WhatsApp.');
        return reply.send({ ok: true });
      }

      if (action === 'WA_SEND' || action === 'WA_DISCARD') {
        const { applyWaHitlCallback } = await import('../telegram/wa_hitl.js');
        const result = await applyWaHitlCallback({
          actionId: targetId,
          action,
          actorUserId: actor.userId,
        });
        await answerCallbackQuery(callback.id, result.message);
        if (chatId && messageId && result.editText) {
          await editTelegramMessage({
            chat_id: chatId,
            message_id: messageId,
            text: result.editText,
            parse_mode: 'Markdown',
          });
        }
        return reply.send({ ok: true });
      }

      if (action === 'W13Y' || action === 'W13N') {
        const { applyTrustPromoteCallback } = await import('../memory/trust_apply.js');
        const result = await applyTrustPromoteCallback({
          policyId: targetId,
          accept: action === 'W13Y',
          actorUserId: actor.userId,
        });
        await answerCallbackQuery(callback.id, result.message);
        if (chatId && messageId) {
          await editTelegramMessage({
            chat_id: chatId,
            message_id: messageId,
            text: result.editText,
            parse_mode: 'Markdown',
          });
        }
        return reply.send({ ok: true });
      }

      if (action !== 'APPROVE' && action !== 'REJECT') {
        return reply.send({ ok: true });
      }

      const [pending] = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, targetId), eq(invoices.status, 'pending')))
        .limit(1);
      if (!pending) {
        await answerCallbackQuery(callback.id, 'This document is no longer pending.');
        if (chatId && messageId) {
          await editTelegramMessage({
            chat_id: chatId,
            message_id: messageId,
            text: '⚠️ *No longer actionable*\n\n_This document was already handled or has expired._',
            parse_mode: 'Markdown',
          });
        }
        return reply.send({ ok: true });
      }

      let approvePatch: {
        taxType: typeof pending.taxType;
        totalAmount: string;
        vendorGstin: string | null;
        buyerGstin: string | null;
      } | null = null;
      if (action === 'APPROVE') {
        const prepared = prepareInvoiceApproval(pending.extractedData);
        if (!prepared.ok) {
          await answerCallbackQuery(
            callback.id,
            `Cannot approve: ${prepared.reason}`.slice(0, 180),
          );
          return reply.send({ ok: true });
        }
        approvePatch = {
          taxType: prepared.computed.taxType,
          totalAmount: prepared.computed.grandTotal.toFixed(2),
          vendorGstin: prepared.nextExtracted.vendorGstin?.value ?? null,
          buyerGstin: prepared.nextExtracted.buyerGstin?.value ?? null,
        };
      }

      const nextStatus = action === 'APPROVE' ? 'approved' : 'rejected';
      const updated = await db
        .update(invoices)
        .set({
          status: nextStatus,
          updatedAt: sql`NOW()`,
          ...(approvePatch
            ? {
                taxType: approvePatch.taxType,
                totalAmount: approvePatch.totalAmount,
                vendorGstin: approvePatch.vendorGstin,
                buyerGstin: approvePatch.buyerGstin,
              }
            : {}),
        })
        .where(and(eq(invoices.id, targetId), eq(invoices.status, 'pending')))
        .returning({ id: invoices.id });

      if (updated.length === 0) {
        await answerCallbackQuery(callback.id, 'This document is no longer pending.');
        if (chatId && messageId) {
          await editTelegramMessage({
            chat_id: chatId,
            message_id: messageId,
            text: '⚠️ *No longer actionable*\n\n_This document was already handled or has expired._',
            parse_mode: 'Markdown',
          });
        }
        return reply.send({ ok: true });
      }

      await db.insert(auditLogs).values({
        action: action === 'APPROVE' ? 'HITL_APPROVED' : 'HITL_REJECTED',
        actor: `USER:${actor.userId}`,
        entityId: targetId,
        metadata: { channel: 'telegram', telegramUserId: callback.from?.id },
      });

      const confirmation =
        action === 'APPROVE'
          ? '✅ *Invoice Approved*\n\n_Stored in the ERP. Awaiting manual Tally batch export._'
          : '❌ *Invoice Rejected*';

      await answerCallbackQuery(callback.id, action === 'APPROVE' ? 'Approved' : 'Rejected');
      if (chatId && messageId) {
        await editTelegramMessage({
          chat_id: chatId,
          message_id: messageId,
          text: confirmation,
          parse_mode: 'Markdown',
        });
      }

      if (action === 'APPROVE') {
        await afterInvoiceApproved({
          invoiceId: targetId,
          imagePath: pending.imagePath,
          vendorName: pending.vendorName ?? pending.extractedData.vendorName.value,
          extracted: pending.extractedData,
          diffs: {},
        });
      }
      return reply.send({ ok: true });
    }

    if (update.message?.photo?.length || update.message?.document) {
      const fileId = update.message.photo?.length
        ? update.message.photo[update.message.photo.length - 1].file_id
        : update.message.document?.file_id;
      if (!fileId) return reply.send({ ok: true });

      const fileMetaRes = await fetch(
        `https://api.telegram.org/bot${telegramBotToken()}/getFile?file_id=${fileId}`,
      );
      const fileMeta = (await fileMetaRes.json()) as { ok: boolean; result?: { file_path?: string } };
      if (fileMeta.ok && fileMeta.result?.file_path) {
        const downloadUrl = `https://api.telegram.org/file/bot${telegramBotToken()}/${fileMeta.result.file_path}`;
        const localFileName = `tg_${Date.now()}_${path.basename(fileMeta.result.file_path)}`;
        const localSavePath = path.resolve(env.MEDIA_STORAGE_PATH, localFileName);
        await mkdir(path.dirname(localSavePath), { recursive: true });
        const imgBuffer = await (await fetch(downloadUrl)).arrayBuffer();
        await writeFile(localSavePath, Buffer.from(imgBuffer));
        const declaredMime =
          update.message.document?.mime_type ??
          (update.message.photo?.length ? 'image/jpeg' : undefined);
        await enqueueGwenJob(
          'document_ocr',
          {
            imagePath: localSavePath,
            source: 'telegram',
            ...(declaredMime ? { declaredMime } : {}),
          },
          { jobId: randomUUID() },
        );
      }
      return reply.send({ ok: true });
    }

    return reply.send({ ok: true });
  });
}
