import { and, eq, gte, lte, sql } from 'drizzle-orm';
import {
  VaultQueryBodySchema,
  VaultResultSchema,
  vaultPass2RowCount,
  vaultQueryFieldError,
  vaultQueryForbiddenForRole,
  type MagicLinkJwtPayload,
  type VaultQuery,
  type VaultResult,
} from '@gwen/shared';
import { db } from '../db/client.js';
import { contactPolicies, invoices, knowledgeLedgers } from '../db/schema.js';

/**
 * W7. Owner: Ben. Parameterized Drizzle only. Never fuse.js a phone onto a ledger
 * and treat that as authorisation to disclose a balance.
 */
export async function runW7Vault(
  body: unknown,
  actor: MagicLinkJwtPayload,
): Promise<{ ok: true; result: VaultResult } | { ok: false; status: number; error: string }> {
  const parsed = VaultQueryBodySchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, status: 400, error: 'Invalid vault query' };
  }
  const query = parsed.data;
  const roleBlock = vaultQueryForbiddenForRole(query.kind, actor.role);
  if (roleBlock) {
    return { ok: false, status: 403, error: roleBlock };
  }
  const fieldError = vaultQueryFieldError(query);
  if (fieldError) {
    return { ok: false, status: 400, error: fieldError };
  }

  const rows = await executeVaultQuery(query, actor);
  const result = VaultResultSchema.parse({
    kind: query.kind,
    rows,
    rowCount: rows.length,
    queriedAt: new Date(),
  });
  if (!vaultPass2RowCount(result)) {
    return { ok: false, status: 500, error: 'VAULT_PASS2: rowCount does not match rows' };
  }
  return { ok: true, result };
}

async function executeVaultQuery(
  query: VaultQuery,
  actor: MagicLinkJwtPayload,
): Promise<Record<string, unknown>[]> {
  switch (query.kind) {
    case 'LEDGER_BALANCE': {
      const name = query.ledgerName!.trim();
      const filters = [eq(knowledgeLedgers.name, name)];
      if (query.companyId) filters.push(eq(knowledgeLedgers.companyId, query.companyId));
      if (query.stateCode) filters.push(eq(knowledgeLedgers.stateCode, query.stateCode));
      const rows = await db
        .select({
          guid: knowledgeLedgers.guid,
          name: knowledgeLedgers.name,
          parentGroup: knowledgeLedgers.parentGroup,
          companyId: knowledgeLedgers.companyId,
          stateCode: knowledgeLedgers.stateCode,
          closingBalance: knowledgeLedgers.closingBalance,
          isDebit: knowledgeLedgers.isDebit,
        })
        .from(knowledgeLedgers)
        .where(and(...filters))
        .limit(1);
      return rows.map((row) => ({
        guid: row.guid,
        name: row.name,
        parentGroup: row.parentGroup,
        companyId: row.companyId,
        stateCode: row.stateCode,
        closingBalance: Number(row.closingBalance ?? 0),
        isDebit: row.isDebit,
      }));
    }
    case 'INVOICE_STATUS': {
      const [row] = await db
        .select({
          id: invoices.id,
          status: invoices.status,
          vendorName: invoices.vendorName,
          totalAmount: invoices.totalAmount,
          taxType: invoices.taxType,
          createdByUserId: invoices.createdByUserId,
        })
        .from(invoices)
        .where(eq(invoices.id, query.invoiceId!))
        .limit(1);
      if (!row) return [];
      if (actor.role === 'clerk' && row.createdByUserId !== actor.sub) {
        return [];
      }
      return [
        {
          id: row.id,
          status: row.status,
          vendorName: row.vendorName,
          totalAmount: row.totalAmount === null ? null : Number(row.totalAmount),
          taxType: row.taxType,
        },
      ];
    }
    case 'VENDOR_HISTORY': {
      const name = query.ledgerName!.trim();
      const rows = await db
        .select({
          id: invoices.id,
          status: invoices.status,
          vendorName: invoices.vendorName,
          totalAmount: invoices.totalAmount,
          createdAt: invoices.createdAt,
        })
        .from(invoices)
        .where(eq(invoices.vendorName, name))
        .orderBy(invoices.createdAt)
        .limit(50);
      return rows.map((row) => ({
        id: row.id,
        status: row.status,
        vendorName: row.vendorName,
        totalAmount: row.totalAmount === null ? null : Number(row.totalAmount),
        createdAt: row.createdAt,
      }));
    }
    case 'CONTACT_POLICY': {
      const phone = query.phoneNumber!.trim();
      const rows = await db
        .select({
          phoneNumber: contactPolicies.phoneNumber,
          contactName: contactPolicies.contactName,
          policyType: contactPolicies.policyType,
          allowedTopics: contactPolicies.allowedTopics,
        })
        .from(contactPolicies)
        .where(eq(contactPolicies.phoneNumber, phone))
        .limit(1);
      return rows;
    }
    case 'APPROVED_TOTALS': {
      const filters = [eq(invoices.status, 'approved')];
      if (query.fromDate) {
        filters.push(gte(invoices.createdAt, sql`${query.fromDate}::date`));
      }
      if (query.toDate) {
        filters.push(lte(invoices.createdAt, sql`${query.toDate}::date + INTERVAL '1 day'`));
      }
      const rows = await db
        .select({
          id: invoices.id,
          totalAmount: invoices.totalAmount,
          vendorName: invoices.vendorName,
        })
        .from(invoices)
        .where(and(...filters));
      const amounts = rows.map((row) => Number(row.totalAmount ?? 0));
      const totalAmount = amounts.reduce((sum, value) => sum + value, 0);
      return [
        {
          count: rows.length,
          totalAmount: Math.round(totalAmount * 100) / 100,
        },
      ];
    }
  }
}
