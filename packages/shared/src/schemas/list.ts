import { z } from 'zod';
import { GstStateCodeSchema } from './document.js';

export const INVOICE_LIST_DEFAULT_LIMIT = 20;
export const INVOICE_LIST_MAX_LIMIT = 100;

/** GET /api/invoices query. Cursor wins over offset when both are sent. */
export const InvoiceListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(INVOICE_LIST_MAX_LIMIT).default(INVOICE_LIST_DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  cursor: z.string().min(1).max(400).optional(),
});

export const InvoiceListResponseSchema = z.object({
  items: z.array(z.record(z.unknown())),
  limit: z.number().int().min(1).max(INVOICE_LIST_MAX_LIMIT),
  offset: z.number().int().nonnegative(),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
});

/** GET /api/ledgers query. companyId is a Tally company key, not a Gwen tenant UUID. */
export const LedgerListQuerySchema = z.object({
  companyId: z.string().trim().min(1).max(120).optional(),
  stateCode: GstStateCodeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(INVOICE_LIST_MAX_LIMIT).default(INVOICE_LIST_DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

export const LedgerListItemSchema = z.object({
  id: z.string().uuid(),
  guid: z.string().min(1),
  name: z.string().min(1),
  parentGroup: z.string().min(1),
  companyId: z.string().min(1),
  stateCode: z.string().nullable(),
  closingBalance: z.string(),
  isDebit: z.boolean(),
  lastSyncedAt: z.coerce.date(),
});

export const LedgerListResponseSchema = z.object({
  items: z.array(LedgerListItemSchema),
  limit: z.number().int().min(1).max(INVOICE_LIST_MAX_LIMIT),
  offset: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});

export type InvoiceListQuery = z.infer<typeof InvoiceListQuerySchema>;
export type InvoiceListResponse = z.infer<typeof InvoiceListResponseSchema>;
export type LedgerListQuery = z.infer<typeof LedgerListQuerySchema>;
export type LedgerListItem = z.infer<typeof LedgerListItemSchema>;
export type LedgerListResponse = z.infer<typeof LedgerListResponseSchema>;
