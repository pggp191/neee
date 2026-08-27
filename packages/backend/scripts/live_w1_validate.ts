import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { env } from '../src/config/env.js';

const API = 'http://127.0.0.1:3000';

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

async function upload(token: string, filePath: string, mime: string): Promise<string> {
  const bytes = await readFile(filePath);
  const form = new FormData();
  form.append('document', new Blob([bytes], { type: mime }), basename(filePath));
  const res = await fetch(`${API}/api/invoices/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const body = (await res.json()) as { intakeJobId?: string; error?: unknown };
  if (!res.ok || !body.intakeJobId) {
    throw new Error(`upload ${basename(filePath)} ${res.status} ${JSON.stringify(body.error)}`);
  }
  return body.intakeJobId;
}

async function pollJob(token: string, jobId: string): Promise<Record<string, unknown>> {
  let last: Record<string, unknown> = {};
  for (let i = 0; i < 20; i += 1) {
    const res = await fetch(`${API}/api/ingest/jobs/${jobId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    last = (await res.json()) as Record<string, unknown>;
    const state = String(last.state ?? '');
    if (state === 'completed' || state === 'failed') return last;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return last;
}

async function main(): Promise<void> {
  const token = await login();
  const files: Array<{ path: string; mime: string }> = [
    { path: process.argv[2], mime: 'application/pdf' },
    { path: process.argv[3], mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    { path: process.argv[4], mime: 'text/csv' },
  ];
  const jobs = [];
  for (const file of files) {
    const jobId = await upload(token, file.path, file.mime);
    const status = await pollJob(token, jobId);
    const steps = Array.isArray(status.steps)
      ? (status.steps as Array<{ id: string; status: string; durationMs?: number }>).map(
          (step) => `${step.id}:${step.status}${step.durationMs != null ? `@${Math.round(step.durationMs)}ms` : ''}`,
        )
      : [];
    jobs.push({
      file: basename(file.path),
      jobId,
      state: status.state ?? null,
      lane: status.lane ?? null,
      invoiceId: status.invoiceId ?? null,
      error: status.error ?? null,
      steps,
    });
  }

  const exportRes = await fetch(`${API}/api/invoices/export-tally`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'download', targetFormat: 'TALLY_XML' }),
  });
  const exported = (await exportRes.json()) as {
    status?: string;
    error?: unknown;
    voucherCount?: number;
    partitions?: Array<{ financialYear: string; voucherCount: number; payload?: string }>;
  };
  const partitions = (exported.partitions ?? []).map((part) => ({
    financialYear: part.financialYear,
    voucherCount: part.voucherCount,
    hasVoucherKey: Boolean(part.payload?.includes('<VOUCHERKEY>')),
    escapedAmpersand: part.payload?.includes('&amp;') ?? false,
    payloadChars: part.payload?.length ?? 0,
  }));

  console.log(
    JSON.stringify({
      ingest: jobs,
      export: {
        http: exportRes.status,
        status: exported.status ?? null,
        error: exported.error ?? null,
        voucherCount: exported.voucherCount ?? null,
        partitions,
      },
    }),
  );
}

void main();
