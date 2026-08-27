import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { env } from '../src/config/env.js';

/**
 * Same path as CameraScanner: POST /api/auth/login then multipart /api/invoices/upload.
 * Does not print the JWT.
 */
async function main(): Promise<void> {
  const filePath = process.argv[2];
  if (!filePath) throw new Error('usage: tsx scripts/pwa_upload.ts <file>');

  const loginRes = await fetch('http://127.0.0.1:3000/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: env.SEED_ADMIN_EMAIL,
      password: env.SEED_ADMIN_PASSWORD,
    }),
  });
  const loginJson = (await loginRes.json()) as { token?: string; error?: unknown };
  if (!loginRes.ok || !loginJson.token) {
    console.log(
      JSON.stringify({
        step: 'login',
        status: loginRes.status,
        error: typeof loginJson.error === 'string' ? loginJson.error : 'login failed',
      }),
    );
    process.exit(1);
  }

  const bytes = await readFile(filePath);
  const name = basename(filePath);
  const mime =
    name.endsWith('.pdf')
      ? 'application/pdf'
      : name.endsWith('.xlsx')
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : name.endsWith('.csv')
          ? 'text/csv'
          : name.endsWith('.png')
            ? 'image/png'
            : 'image/jpeg';
  const form = new FormData();
  form.append('document', new Blob([bytes], { type: mime }), name);
  form.append('source', 'pwa');

  const up = await fetch('http://127.0.0.1:3000/api/invoices/upload', {
    method: 'POST',
    headers: { Authorization: `Bearer ${loginJson.token}` },
    body: form,
  });
  const body = (await up.json()) as Record<string, unknown>;
  console.log(
    JSON.stringify({
      step: 'upload',
      file: basename(filePath),
      status: up.status,
      intakeJobId: body.intakeJobId ?? null,
      error: body.error ?? null,
    }),
  );
}

void main();
