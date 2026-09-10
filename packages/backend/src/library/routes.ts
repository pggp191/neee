import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import { fileTypeFromBuffer } from 'file-type';
import { desc, eq } from 'drizzle-orm';
import {
  LibraryAskRequestSchema,
  LibraryAskResultSchema,
  LibraryDocumentListQuerySchema,
  LibraryDocumentListResponseSchema,
  LibraryDocumentParamsSchema,
  LibraryUploadResultSchema,
  type MagicLinkJwtPayload,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { libraryDocuments } from '../db/schema.js';
import { requireRole } from '../middleware/rbac.js';
import { enqueueLibraryIngest, sha256Hex, toLibraryDocument } from './ingest.js';
import { runW17Ask } from './w17.js';

function libraryDir(): string {
  return path.resolve(env.LIBRARY_STORAGE_PATH);
}

function safeLibraryFile(originalPath: string): string | null {
  const resolved = path.resolve(originalPath);
  const root = path.resolve(libraryDir());
  if (!resolved.startsWith(root + path.sep) && resolved !== root) return null;
  return resolved;
}

export const libraryRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/api/library/documents',
    { preHandler: requireRole('admin') },
    async (request, reply) => {
      const claims = request.user as MagicLinkJwtPayload;
      const file = await request.file();
      if (!file) {
        return reply.status(400).send({ error: 'Missing PDF file' });
      }
      const buffer = await file.toBuffer();
      const detected = await fileTypeFromBuffer(buffer);
      if (detected?.mime !== 'application/pdf') {
        return reply.status(415).send({ error: 'Digital PDF only (magic bytes). Scans and other types are refused.' });
      }
      const titleField = file.fields && 'title' in file.fields ? file.fields.title : undefined;
      const titleRaw =
        titleField && !Array.isArray(titleField) && 'value' in titleField
          ? String(titleField.value)
          : file.filename || 'untitled.pdf';
      const title = titleRaw.replace(/[/\\]/g, ' ').trim().slice(0, 240) || 'untitled.pdf';
      const digest = sha256Hex(buffer);
      const localName = `${digest}.pdf`;
      const originalPath = path.join(libraryDir(), localName);
      await mkdir(path.dirname(originalPath), { recursive: true });
      await writeFile(originalPath, buffer);

      const [row] = await db
        .insert(libraryDocuments)
        .values({
          title,
          originalPath,
          sha256: digest,
          mime: 'application/pdf',
          status: 'queued',
          createdByUserId: claims.sub,
        })
        .returning();
      if (!row) {
        return reply.status(500).send({ error: 'Failed to persist library document' });
      }
      await enqueueLibraryIngest(row.id, originalPath);
      return reply.status(201).send(
        LibraryUploadResultSchema.parse({
          status: 'queued',
          document: toLibraryDocument(row),
        }),
      );
    },
  );

  fastify.get('/api/library/documents', { preHandler: requireRole('admin') }, async (request, reply) => {
    const parsed = LibraryDocumentListQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid library list query' });
    }
    const { limit, offset } = parsed.data;
    const rows = await db
      .select()
      .from(libraryDocuments)
      .orderBy(desc(libraryDocuments.createdAt))
      .limit(limit + 1)
      .offset(offset);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return LibraryDocumentListResponseSchema.parse({
      items: page.map(toLibraryDocument),
      limit,
      offset,
      hasMore,
    });
  });

  fastify.get(
    '/api/library/documents/:id',
    { preHandler: requireRole('admin') },
    async (request, reply) => {
      const parsed = LibraryDocumentParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Invalid document id' });
      }
      const [row] = await db
        .select()
        .from(libraryDocuments)
        .where(eq(libraryDocuments.id, parsed.data.id))
        .limit(1);
      if (!row) {
        return reply.status(404).send({ error: 'Library document not found' });
      }
      return toLibraryDocument(row);
    },
  );

  fastify.get(
    '/api/library/documents/:id/file',
    { preHandler: requireRole('admin') },
    async (request, reply) => {
      const parsed = LibraryDocumentParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Invalid document id' });
      }
      const [row] = await db
        .select()
        .from(libraryDocuments)
        .where(eq(libraryDocuments.id, parsed.data.id))
        .limit(1);
      if (!row) {
        return reply.status(404).send({ error: 'Library document not found' });
      }
      const filePath = safeLibraryFile(row.originalPath);
      if (!filePath) {
        return reply.status(404).send({ error: 'Original file path is not under the library store' });
      }
      reply.header('content-type', 'application/pdf');
      reply.header('content-disposition', `attachment; filename="${path.basename(filePath)}"`);
      return reply.send(createReadStream(filePath));
    },
  );

  fastify.post('/api/library/ask', { preHandler: requireRole('admin') }, async (request, reply) => {
    request.raw.setTimeout(180_000);
    const claims = request.user as MagicLinkJwtPayload;
    const parsed = LibraryAskRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid library ask' });
    }
    const outcome = await runW17Ask(parsed.data, claims);
    if (!outcome.ok) {
      return reply.status(outcome.status).send({ error: outcome.error });
    }
    return LibraryAskResultSchema.parse(outcome.result);
  });
};
