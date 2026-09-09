import { and, desc, eq, sql } from 'drizzle-orm';
import Fuse from 'fuse.js';
import {
  ExportBatchRequestSchema,
  ExportBatchResultSchema,
  GeneratedQueryResultSchema,
  LedgerListItemSchema,
  TallySyncVoucherPayloadSchema,
  determineTaxType,
  formatInr,
  isZeroTaxAcceptable,
  resolveFinancialYear,
  type ExportBatchRequest,
  type ExportBatchResult,
  type ExtractedInvoice,
  type DocumentType,
  type GeneratedQueryResult,
  type LedgerListItem,
  type TallySyncVoucherPayload,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { getReadonlySql } from '../db/readonly.js';
import {
  exportBatches,
  invoices,
  knowledgeLedgers,
  ledgerAliases,
  voucherSequences,
} from '../db/schema.js';
import { validateGreySql } from '../sql_guard/parser.js';
import { xmlEscape } from '../utils/xml_escape.js';

function normaliseVendorName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

export type LedgerScope = {
  companyId?: string;
  stateCode?: string;
};

function ledgerScopeWhere(scope?: LedgerScope) {
  const parts = [];
  if (scope?.companyId) parts.push(eq(knowledgeLedgers.companyId, scope.companyId));
  if (scope?.stateCode) parts.push(eq(knowledgeLedgers.stateCode, scope.stateCode));
  return parts.length ? and(...parts) : undefined;
}

export const TALLY_PURCHASE_LEDGER = 'Purchase Account';
export const TALLY_CGST_LEDGER = 'CGST';
export const TALLY_SGST_LEDGER = 'SGST';
export const TALLY_IGST_LEDGER = 'IGST';

export type BenRecomputeResult = {
  subtotal: number;
  taxAmount: number;
  grandTotal: number;
  taxType: ReturnType<typeof determineTaxType>;
  zeroTaxAcceptable: boolean;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  hitlReason?: string;
};

function emptyGstSplit(): Pick<BenRecomputeResult, 'cgstAmount' | 'sgstAmount' | 'igstAmount'> {
  return { cgstAmount: 0, sgstAmount: 0, igstAmount: 0 };
}

export function splitGstDuties(
  taxType: ReturnType<typeof determineTaxType>,
  taxAmount: number,
  documentType: DocumentType | undefined,
): Pick<BenRecomputeResult, 'cgstAmount' | 'sgstAmount' | 'igstAmount'> {
  if (documentType === 'BILL_OF_SUPPLY' || taxAmount <= 0 || taxType === 'UNKNOWN') {
    return emptyGstSplit();
  }
  if (taxType === 'INTRA_STATE') {
    const cgstAmount = Math.round((taxAmount / 2) * 100) / 100;
    const sgstAmount = Math.round((taxAmount - cgstAmount) * 100) / 100;
    return { cgstAmount, sgstAmount, igstAmount: 0 };
  }
  if (taxType === 'INTER_STATE') {
    return { cgstAmount: 0, sgstAmount: 0, igstAmount: Math.round(taxAmount * 100) / 100 };
  }
  return emptyGstSplit();
}

function haltRecompute(
  taxType: ReturnType<typeof determineTaxType>,
  zeroTaxAcceptable: boolean,
  hitlReason: string,
  partial?: { subtotal?: number; taxAmount?: number; grandTotal?: number },
): BenRecomputeResult {
  return {
    subtotal: partial?.subtotal ?? 0,
    taxAmount: partial?.taxAmount ?? 0,
    grandTotal: partial?.grandTotal ?? 0,
    taxType,
    zeroTaxAcceptable,
    hitlReason,
    ...emptyGstSplit(),
  };
}

export class BenVaultAgent {
  public static async matchLedger(
    rawVendorName: string,
    scope?: LedgerScope,
  ): Promise<{ matched: boolean; ledgerGuid?: string; ledgerName?: string }> {
    const cleanName = normaliseVendorName(rawVendorName);
    const scopeWhere = ledgerScopeWhere(scope);

    const [aliasMatch] = await db
      .select({
        ledgerGuid: ledgerAliases.ledgerGuid,
        ledgerName: knowledgeLedgers.name,
      })
      .from(ledgerAliases)
      .innerJoin(knowledgeLedgers, eq(ledgerAliases.ledgerGuid, knowledgeLedgers.guid))
      .where(
        scopeWhere
          ? and(eq(ledgerAliases.rawVendorName, cleanName), scopeWhere)
          : eq(ledgerAliases.rawVendorName, cleanName),
      )
      .limit(1);

    if (aliasMatch) {
      return { matched: true, ledgerGuid: aliasMatch.ledgerGuid, ledgerName: aliasMatch.ledgerName };
    }

    const allLedgers = await db.select().from(knowledgeLedgers).where(scopeWhere);
    const fuse = new Fuse(allLedgers, {
      keys: ['name'],
      includeScore: true,
      threshold: env.FUSE_LEDGER_THRESHOLD,
    });
    const top = fuse.search(cleanName)[0];
    if (top && top.score !== undefined && top.score <= env.FUSE_LEDGER_THRESHOLD) {
      return { matched: true, ledgerGuid: top.item.guid, ledgerName: top.item.name };
    }
    return { matched: false };
  }

  public static async listLedgers(
    scope: LedgerScope & { limit: number; offset: number },
  ): Promise<{ items: LedgerListItem[]; hasMore: boolean }> {
    const rows = await db
      .select()
      .from(knowledgeLedgers)
      .where(ledgerScopeWhere(scope))
      .orderBy(desc(knowledgeLedgers.lastSyncedAt), knowledgeLedgers.name)
      .limit(scope.limit + 1)
      .offset(scope.offset);

    const hasMore = rows.length > scope.limit;
    const page = hasMore ? rows.slice(0, scope.limit) : rows;
    const items = page.map((row) =>
      LedgerListItemSchema.parse({
        id: row.id,
        guid: row.guid,
        name: row.name,
        parentGroup: row.parentGroup,
        companyId: row.companyId,
        stateCode: row.stateCode,
        closingBalance: row.closingBalance ?? '0.00',
        isDebit: row.isDebit,
        lastSyncedAt: row.lastSyncedAt,
      }),
    );
    return { items, hasMore };
  }

  public static async requireLedgerByName(name: string): Promise<string> {
    const [row] = await db
      .select({ name: knowledgeLedgers.name })
      .from(knowledgeLedgers)
      .where(eq(knowledgeLedgers.name, name))
      .limit(1);
    if (!row) {
      throw new Error(`Required Tally ledger '${name}' is missing from knowledge_ledgers`);
    }
    return row.name;
  }

  public static recomputeTotals(extracted: ExtractedInvoice): BenRecomputeResult {
    const documentType = extracted.documentType?.value;
    const lineRates = extracted.lineItems.map((line) => line.taxRate.value);
    const zeroTaxAcceptable = isZeroTaxAcceptable(documentType, lineRates);
    const taxType = determineTaxType(extracted.vendorGstin?.value, extracted.buyerGstin?.value);

    if (taxType === 'UNKNOWN') {
      return haltRecompute(taxType, zeroTaxAcceptable, 'UNKNOWN_TAX_TYPE');
    }
    if (documentType !== 'BILL_OF_SUPPLY' && documentType !== 'TAX_INVOICE') {
      return haltRecompute(taxType, zeroTaxAcceptable, 'DOCUMENT_TYPE_HITL');
    }
    if (extracted.lineItems.length === 0) {
      return haltRecompute(taxType, zeroTaxAcceptable, 'MISSING_LINE_ITEMS');
    }

    let subtotal = 0;
    let taxAmount = 0;
    for (const line of extracted.lineItems) {
      if (line.taxRate.value === null) {
        return haltRecompute(taxType, zeroTaxAcceptable, 'TAX_RATE_NOT_FOUND');
      }
      const discount = line.discountPercent?.value ?? 0;
      const lineSubtotal =
        Math.round(line.quantity.value * line.unitPrice.value * (1 - discount / 100) * 100) / 100;
      subtotal += lineSubtotal;
      taxAmount += lineSubtotal * (line.taxRate.value / 100);
    }

    if (taxAmount === 0 && !zeroTaxAcceptable) {
      return haltRecompute(taxType, zeroTaxAcceptable, 'ZERO_TAX_NOT_BILL_OF_SUPPLY', {
        subtotal,
        taxAmount: 0,
        grandTotal: subtotal,
      });
    }

    const appliedTax = documentType === 'BILL_OF_SUPPLY' ? 0 : taxAmount;
    const grandTotal = Math.round((subtotal + appliedTax) * 100) / 100;
    return {
      subtotal,
      taxAmount: appliedTax,
      grandTotal,
      taxType,
      zeroTaxAcceptable,
      ...splitGstDuties(taxType, appliedTax, documentType),
    };
  }

  public static gatePass2(
    computed: BenRecomputeResult,
    observedTotal: number,
  ): { ok: true } | { ok: false; reason: string } {
    if (computed.hitlReason) {
      return { ok: false, reason: `Ben Recompute Rejected: ${computed.hitlReason}` };
    }
    const discrepancy = Math.abs(computed.grandTotal - observedTotal);
    if (discrepancy > 0.5) {
      return {
        ok: false,
        reason: `Arithmetic Mismatch: Computed total (${formatInr(computed.grandTotal)}) differs from observed total (${formatInr(observedTotal)}) by ${formatInr(discrepancy)} (> ${formatInr(0.5)}).`,
      };
    }
    return { ok: true };
  }

  public static buildPurchaseTaxLines(
    computed: BenRecomputeResult,
    ledgers: { purchase: string; cgst: string; sgst: string; igst: string },
  ): TallySyncVoucherPayload['lineItems'] {
    const lines: TallySyncVoucherPayload['lineItems'] = [
      { itemLedger: ledgers.purchase, amount: computed.subtotal, isDebit: true },
    ];
    if (computed.cgstAmount > 0) {
      lines.push({ itemLedger: ledgers.cgst, amount: computed.cgstAmount, isDebit: true });
    }
    if (computed.sgstAmount > 0) {
      lines.push({ itemLedger: ledgers.sgst, amount: computed.sgstAmount, isDebit: true });
    }
    if (computed.igstAmount > 0) {
      lines.push({ itemLedger: ledgers.igst, amount: computed.igstAmount, isDebit: true });
    }
    return lines;
  }

  public static async executeGeneratedSelect(params: {
    question: string;
    sql: string;
  }): Promise<GeneratedQueryResult> {
    const guard = validateGreySql(params.sql);
    if (!guard.ok) {
      return GeneratedQueryResultSchema.parse({
        question: params.question,
        sql: params.sql,
        accepted: false,
        rejectionReason: guard.reason,
        rows: [],
        rowCount: 0,
        truncated: false,
        executedAt: null,
      });
    }

    const readonly = getReadonlySql();
    class Rollback extends Error {
      constructor(public rows: Record<string, unknown>[]) {
        super('READONLY_ROLLBACK');
      }
    }

    try {
      await readonly.begin(async (tx) => {
        await tx`SET LOCAL statement_timeout = '5s'`;
        const rows = (await tx.unsafe(guard.sql)) as Record<string, unknown>[];
        throw new Rollback(rows.slice(0, env.SQL_GUARD_MAX_ROWS));
      });
      return GeneratedQueryResultSchema.parse({
        question: params.question,
        sql: guard.sql,
        accepted: true,
        rejectionReason: null,
        rows: [],
        rowCount: 0,
        truncated: false,
        executedAt: new Date(),
      });
    } catch (err) {
      if (err instanceof Rollback) {
        return GeneratedQueryResultSchema.parse({
          question: params.question,
          sql: guard.sql,
          accepted: true,
          rejectionReason: null,
          rows: err.rows,
          rowCount: err.rows.length,
          truncated: err.rows.length >= env.SQL_GUARD_MAX_ROWS,
          executedAt: new Date(),
        });
      }
      throw err;
    }
  }

  public static async voucherExistsInTally(voucherKey: string): Promise<boolean> {
    if (!env.TALLY_SYNC_ENABLED) return false;
    const xml = `<ENVELOPE><HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER><BODY><EXPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA><TALLYMESSAGE><VOUCHER><VOUCHERKEY>${xmlEscape(voucherKey)}</VOUCHERKEY></VOUCHER></TALLYMESSAGE></REQUESTDATA></EXPORTDATA></BODY></ENVELOPE>`;
    const result = await this.pushToTally(xml);
    return result.success && result.responseText.includes(voucherKey);
  }

  public static buildTallyVoucherXml(payload: TallySyncVoucherPayload): string {
    const parsed = TallySyncVoucherPayloadSchema.parse(payload);
    const formattedDate = parsed.date.replace(/-/g, '');

    return `<TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER VCHTYPE="${xmlEscape(parsed.voucherType)}" ACTION="Create">
            <DATE>${formattedDate}</DATE>
            <VOUCHERKEY>${xmlEscape(parsed.voucherKey)}</VOUCHERKEY>
            <REFERENCE>${xmlEscape(parsed.voucherKey)}</REFERENCE>
            ${parsed.voucherNumber ? `<VOUCHERNUMBER>${xmlEscape(parsed.voucherNumber)}</VOUCHERNUMBER>` : ''}
            <NARRATION>${xmlEscape(parsed.narration)}</NARRATION>
            <VOUCHERTYPENAME>${xmlEscape(parsed.voucherType)}</VOUCHERTYPENAME>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>${xmlEscape(parsed.ledgerName)}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>${parsed.amount.toFixed(2)}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            ${parsed.lineItems
              .map(
                (item) => `
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>${xmlEscape(item.itemLedger)}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>${item.isDebit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
              <AMOUNT>-${item.amount.toFixed(2)}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>`,
              )
              .join('')}
          </VOUCHER>
        </TALLYMESSAGE>`;
  }

  public static wrapEnvelope(vouchersXml: string): string {
    return `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA>${vouchersXml}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
  }

  public static async pushToTally(xml: string): Promise<{ success: boolean; responseText: string }> {
    if (!env.TALLY_SYNC_ENABLED) {
      return { success: false, responseText: 'TALLY_SYNC_ENABLED=false' };
    }
    try {
      const response = await fetch(`http://${env.TALLY_HOST}:${env.TALLY_PORT}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/xml' },
        body: xml,
      });
      const responseText = await response.text();
      return { success: response.ok, responseText };
    } catch (err) {
      return {
        success: false,
        responseText: err instanceof Error ? err.message : 'Tally unreachable',
      };
    }
  }

  public static async exportApprovedBatch(
    request: ExportBatchRequest,
    actorUserId: string,
  ): Promise<ExportBatchResult> {
    const parsed = ExportBatchRequestSchema.parse(request);

    const approved = await db.select().from(invoices).where(eq(invoices.status, 'approved'));
    const selected = parsed.invoiceIds
      ? approved.filter((row) => parsed.invoiceIds!.includes(row.id))
      : approved;

    const byFy = new Map<string, typeof selected>();
    for (const inv of selected) {
      const fy =
        parsed.financialYear ??
        inv.financialYear ??
        resolveFinancialYear(inv.extractedData.invoiceDate.value).label;
      if (parsed.financialYear && fy !== parsed.financialYear) continue;
      if (!byFy.has(fy)) byFy.set(fy, []);
      byFy.get(fy)!.push(inv);
    }

    if (byFy.size === 0) {
      throw new Error('No approved invoices in export scope');
    }

    const groupId = crypto.randomUUID();
    const prefix = env.VOUCHER_PREFIX_PURCHASE;
    const pad = env.VOUCHER_NUMBER_PAD;
    const partitions: ExportBatchResult['partitions'] = [];
    let voucherCount = 0;
    let totalAmount = 0;
    const skippedExisting: string[] = [];

    await db.transaction(async (tx) => {
      for (const [financialYear, rows] of byFy.entries()) {
        await tx.execute(sql`
          INSERT INTO voucher_sequences (id, financial_year, prefix, next_number, updated_at)
          VALUES (gen_random_uuid(), ${financialYear}, ${prefix}, 1, NOW())
          ON CONFLICT (financial_year, prefix) DO NOTHING
        `);

        const locked = await tx.execute(sql`
          SELECT next_number FROM voucher_sequences
          WHERE financial_year = ${financialYear} AND prefix = ${prefix}
          FOR UPDATE
        `);
        const lockedRows = locked as unknown as Array<{ next_number: number }>;
        let nextNumber = Number(lockedRows[0]?.next_number ?? 1);

        const voucherXmlParts: string[] = [];
        let partitionTotal = 0;
        const dutyCache = new Map<string, string>();
        const ledgerByName = async (name: string): Promise<string> => {
          const cached = dutyCache.get(name);
          if (cached) return cached;
          const resolved = await BenVaultAgent.requireLedgerByName(name);
          dutyCache.set(name, resolved);
          return resolved;
        };

        for (const inv of rows) {
          const exists = await BenVaultAgent.voucherExistsInTally(inv.id);
          if (exists) {
            skippedExisting.push(inv.id);
            continue;
          }

          const extracted = inv.extractedData;
          const computed = BenVaultAgent.recomputeTotals(extracted);
          const gate = BenVaultAgent.gatePass2(computed, extracted.totalAmount.value);
          if (!gate.ok) {
            throw new Error(`Cannot export invoice ${inv.id}: ${gate.reason}`);
          }
          if (Math.abs(Number(inv.totalAmount) - computed.grandTotal) > 0.5) {
            throw new Error(
              `Cannot export invoice ${inv.id}: stored total_amount is not Ben's recomputed grand total`,
            );
          }

          const vendorRaw = inv.vendorName ?? extracted.vendorName.value;
          const ledgerMatch = await BenVaultAgent.matchLedger(vendorRaw);
          if (!ledgerMatch.matched || !ledgerMatch.ledgerName) {
            throw new Error(
              `Cannot export invoice ${inv.id}: vendor '${vendorRaw}' is not mapped. Add a ledger_aliases row or a knowledge_ledgers match before W2.`,
            );
          }

          const lineItems = BenVaultAgent.buildPurchaseTaxLines(computed, {
            purchase: await ledgerByName(TALLY_PURCHASE_LEDGER),
            cgst: computed.cgstAmount > 0 ? await ledgerByName(TALLY_CGST_LEDGER) : TALLY_CGST_LEDGER,
            sgst: computed.sgstAmount > 0 ? await ledgerByName(TALLY_SGST_LEDGER) : TALLY_SGST_LEDGER,
            igst: computed.igstAmount > 0 ? await ledgerByName(TALLY_IGST_LEDGER) : TALLY_IGST_LEDGER,
          });

          let voucherNumber = inv.voucherNumber;
          if (!voucherNumber) {
            voucherNumber = `${financialYear}/${prefix}/${String(nextNumber).padStart(pad, '0')}`;
            nextNumber += 1;
            await tx
              .update(invoices)
              .set({
                voucherNumber,
                financialYear,
                updatedAt: sql`NOW()`,
              })
              .where(and(eq(invoices.id, inv.id), eq(invoices.status, 'approved')));
          }

          partitionTotal += computed.grandTotal;
          voucherXmlParts.push(
            BenVaultAgent.buildTallyVoucherXml({
              invoiceId: inv.id,
              voucherType: 'Purchase',
              ledgerName: ledgerMatch.ledgerName,
              amount: computed.grandTotal,
              date: extracted.invoiceDate.value,
              narration: `Imported Inv #${extracted.invoiceNumber?.value || inv.id}`,
              voucherKey: inv.id,
              voucherNumber,
              financialYear,
              lineItems,
            }),
          );
        }

        await tx
          .update(voucherSequences)
          .set({ nextNumber, updatedAt: sql`NOW()` })
          .where(
            and(
              eq(voucherSequences.financialYear, financialYear),
              eq(voucherSequences.prefix, prefix),
            ),
          );

        const payload = BenVaultAgent.wrapEnvelope(voucherXmlParts.join('\n'));
        const [batch] = await tx
          .insert(exportBatches)
          .values({
            groupId,
            financialYear,
            createdByUserId: actorUserId,
            mode: parsed.mode,
            targetFormat: parsed.targetFormat,
            status: 'GENERATED',
            voucherCount: rows.length,
            totalAmount: partitionTotal.toFixed(2),
            skippedExisting: [],
            filePath: parsed.mode === 'download' ? null : null,
          })
          .returning({ id: exportBatches.id });

        for (const inv of rows) {
          await tx
            .update(invoices)
            .set({ exportBatchId: batch.id, updatedAt: sql`NOW()` })
            .where(eq(invoices.id, inv.id));
        }

        partitions.push({
          financialYear,
          voucherCount: rows.length,
          totalAmount: partitionTotal,
          payload,
        });
        voucherCount += rows.length;
        totalAmount += partitionTotal;
      }
    });

    return ExportBatchResultSchema.parse({
      batchId: groupId,
      mode: parsed.mode,
      targetFormat: parsed.targetFormat,
      voucherCount,
      skippedExisting,
      totalAmount,
      partitions,
    });
  }
}
