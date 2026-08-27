import { env } from '../src/config/env.js';

const API = 'http://127.0.0.1:3000';

type InvoiceRow = {
  id: string;
  status: string;
  updatedAt: string;
  vendorName: string | null;
  totalAmount: string | number;
  taxType: string | null;
};

async function login(): Promise<string> {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD }),
  });
  const body = (await res.json()) as { token?: string };
  if (!res.ok || !body.token) throw new Error(`login ${res.status}`);
  return body.token;
}

async function exportTally(token: string): Promise<{ http: number; body: Record<string, unknown> }> {
  const res = await fetch(`${API}/api/invoices/export-tally`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'download', targetFormat: 'TALLY_XML' }),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { http: res.status, body };
}

async function main(): Promise<void> {
  const token = await login();
  const before = await exportTally(token);

  if (process.argv.includes('--approve-pending')) {
    const listRes = await fetch(`${API}/api/invoices`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const rows = (await listRes.json()) as InvoiceRow[];
    const approved: Array<{ id: string; http: number; error?: unknown }> = [];
    for (const row of rows.filter((item) => item.status === 'pending')) {
      const res = await fetch(`${API}/api/invoices/${row.id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedUpdatedAt: row.updatedAt }),
      });
      const body = (await res.json()) as { error?: unknown };
      approved.push({ id: row.id, http: res.status, error: body.error });
    }
    const afterApprove = await exportTally(token);
    const partitions = Array.isArray(afterApprove.body.partitions)
      ? (afterApprove.body.partitions as Array<{ financialYear: string; voucherCount: number; payload?: string }>).map(
          (part) => ({
            financialYear: part.financialYear,
            voucherCount: part.voucherCount,
            hasVoucherKey: Boolean(part.payload?.includes('<VOUCHERKEY>')),
            escapedAmpersand: part.payload?.includes('&amp;') ?? false,
            hasCgst: Boolean(part.payload?.includes('<LEDGERNAME>CGST</LEDGERNAME>')),
            hasSgst: Boolean(part.payload?.includes('<LEDGERNAME>SGST</LEDGERNAME>')),
            hasIgst: Boolean(part.payload?.includes('<LEDGERNAME>IGST</LEDGERNAME>')),
            payloadChars: part.payload?.length ?? 0,
          }),
        )
      : [];
    console.log(
      JSON.stringify({
        firstExport: { http: before.http, error: before.body.error ?? null },
        approved,
        secondExport: {
          http: afterApprove.http,
          status: afterApprove.body.status ?? null,
          error: afterApprove.body.error ?? null,
          voucherCount: afterApprove.body.voucherCount ?? null,
          partitions,
        },
      }),
    );
    return;
  }

  console.log(JSON.stringify({ http: before.http, error: before.body.error ?? null }));
}

void main();
