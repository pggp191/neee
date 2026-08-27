import { and, desc, eq, lt, or, type SQL } from 'drizzle-orm';
import {
  InvoiceListQuerySchema,
  InvoiceListResponseSchema,
  type InvoiceListQuery,
  type InvoiceListResponse,
} from '@gwen/shared';
import { db } from '../db/client.js';
import { invoices } from '../db/schema.js';

export type InvoiceCursor = { createdAt: Date; id: string };

export function encodeInvoiceCursor(row: InvoiceCursor): string {
  return Buffer.from(`${row.createdAt.toISOString()}\t${row.id}`, 'utf8').toString('base64url');
}

export function decodeInvoiceCursor(raw: string): InvoiceCursor | null {
  try {
    const text = Buffer.from(raw, 'base64url').toString('utf8');
    const tab = text.indexOf('\t');
    if (tab < 0) return null;
    const iso = text.slice(0, tab);
    const id = text.slice(tab + 1);
    const createdAt = new Date(iso);
    if (Number.isNaN(createdAt.getTime())) return null;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return null;
    }
    return { createdAt, id };
  } catch {
    return null;
  }
}

export async function listInvoicesPage(params: {
  actor: { sub: string; role: string };
  query: unknown;
}): Promise<{ ok: true; result: InvoiceListResponse } | { ok: false; status: number; error: string }> {
  const parsed = InvoiceListQuerySchema.safeParse(params.query ?? {});
  if (!parsed.success) {
    return { ok: false, status: 400, error: 'Invalid invoice list query' };
  }
  const query: InvoiceListQuery = parsed.data;
  let cursor: InvoiceCursor | null = null;
  if (query.cursor) {
    cursor = decodeInvoiceCursor(query.cursor);
    if (!cursor) {
      return { ok: false, status: 400, error: 'Invalid cursor' };
    }
  }

  const filters: SQL[] = [];
  if (params.actor.role === 'clerk') {
    filters.push(eq(invoices.createdByUserId, params.actor.sub));
  }
  if (cursor) {
    const cursorClause = or(
      lt(invoices.createdAt, cursor.createdAt),
      and(eq(invoices.createdAt, cursor.createdAt), lt(invoices.id, cursor.id)),
    );
    if (cursorClause) filters.push(cursorClause);
  }

  const where = filters.length > 0 ? and(...filters) : undefined;
  const offset = cursor ? 0 : query.offset;
  const rows = await db
    .select()
    .from(invoices)
    .where(where)
    .orderBy(desc(invoices.createdAt), desc(invoices.id))
    .limit(query.limit + 1)
    .offset(offset);

  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const last = page[page.length - 1];
  return {
    ok: true,
    result: InvoiceListResponseSchema.parse({
      items: page as unknown as Record<string, unknown>[],
      limit: query.limit,
      offset,
      nextCursor: hasMore && last ? encodeInvoiceCursor({ createdAt: last.createdAt, id: last.id }) : null,
      hasMore,
    }),
  };
}
