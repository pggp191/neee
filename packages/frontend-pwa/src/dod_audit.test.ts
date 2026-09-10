import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  ADMIN_ONLY_PATHS,
  PWA_PATHS,
  PWA_ROUTES,
  getRouteTitle,
  isAdminRoute,
  selectedMenuKey,
  stripSearchParam,
} from './pwa_routes.ts';
import { clampOverlayCoord, OVERLAY_COORD_MAX, OVERLAY_COORD_MIN, parseStarkOverlayBoxes } from './utils/ocr_boxes.ts';

const SRC = dirname(fileURLToPath(import.meta.url));
const PKG = join(SRC, '..');

function walkSource(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSource(full));
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

const FILES = walkSource(SRC);
const BUNDLE = FILES.map((file) => ({ file, text: readFileSync(file, 'utf8') }));
function readRel(rel: string): string {
  return readFileSync(join(SRC, rel), 'utf8');
}

test('canonical route table is exactly 10 surfaces', () => {
  assert.equal(PWA_ROUTES.length, 10);
  assert.deepEqual(
    PWA_ROUTES.map((route) => route.path),
    [
      '/',
      '/scan',
      '/analytics',
      '/compose',
      '/chat',
      '/grounding',
      '/invoices/:id',
      '/policies',
      '/training-review',
      '/gates',
    ],
  );
  const invoice = PWA_ROUTES.find((route) => route.path === '/invoices/:id');
  assert.equal(invoice?.inMenu, false);
  assert.equal(selectedMenuKey('/invoices/abc'), '/');
  assert.deepEqual([...ADMIN_ONLY_PATHS], ['/policies', '/training-review', '/gates']);
  assert.equal(isAdminRoute('/policies'), true);
  assert.equal(isAdminRoute('/training-review'), true);
  assert.equal(isAdminRoute('/gates'), true);
  assert.equal(isAdminRoute('/chat'), false);
  assert.equal(PWA_PATHS.invoice, '/invoices/:id');
});

test('getRouteTitle brands every surface with Gwen ERP', () => {
  for (const route of PWA_ROUTES) {
    assert.match(route.title, /— Gwen ERP$/);
  }
  assert.equal(getRouteTitle('/scan'), 'Ingest & Trace — Gwen ERP');
  assert.equal(getRouteTitle('/invoices/abc-id'), 'Invoice Editor — Gwen ERP');
  assert.equal(getRouteTitle('/unknown-surface'), 'Ledger Records — Gwen ERP');
});

test('stripSearchParam uses history.replaceState and is safe without window', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: undefined, configurable: true });
  assert.doesNotThrow(() => stripSearchParam('token'));

  const calls: string[] = [];
  const loc = {
    href: 'http://127.0.0.1:5173/invoices/abc?token=secret&job=1',
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: loc,
      history: {
        state: { keep: true },
        replaceState(_state: unknown, _title: string, url: string) {
          calls.push(url);
        },
      },
    },
  });
  stripSearchParam('token');
  assert.equal(calls[0], '/invoices/abc?job=1');

  if (previous) Object.defineProperty(globalThis, 'window', previous);
  else delete (globalThis as { window?: unknown }).window;
});

test('session JWT lives in sessionStorage under SESSION_TOKEN_KEY', () => {
  const api = readRel('api.ts');
  assert.match(api, /export const SESSION_TOKEN_KEY = 'gwen\.jwt'/);
  assert.match(api, /sessionStorage\.setItem\(SESSION_TOKEN_KEY/);
  assert.equal(api.includes('localStorage.getItem(SESSION_TOKEN_KEY)'), false);
  assert.equal(api.includes('localStorage.setItem(SESSION_TOKEN_KEY'), false);
  assert.equal(api.includes('X-Gwen-Role'), false);
  assert.match(api, /localStorage\.removeItem\(key\)/);
});

test('shell wraps AntdApp, gwen-main landmark, AdminGate, and wildcard home redirect', () => {
  const app = readRel('App.tsx');
  assert.match(app, /<AntdApp>/);
  assert.match(app, /<Content id="gwen-main"/);
  assert.match(app, /<AdminGate>/);
  assert.match(app, /path="\*" element=\{<Navigate to="\/" replace \/>\}/);
  assert.match(app, /getRouteTitle\(/);
  assert.match(app, /stripSearchParam\('token'\)/);
  assert.match(readRel('components/AdminGate.tsx'), /role="alert"/);
  assert.match(readRel('pages/RecordEditPage.tsx'), /stripSearchParam\('token'\)/);
});

test('listed pages consume AntdApp.useApp instead of static message imports', () => {
  const pages = [
    'pages/ChatPage.tsx',
    'pages/GroundingPage.tsx',
    'pages/PoliciesPage.tsx',
    'pages/CompositionPage.tsx',
    'pages/RecordEditPage.tsx',
    'pages/TrainingReviewPage.tsx',
    'components/RecordTable.tsx',
    'components/CameraScanner.tsx',
    'components/LoginCard.tsx',
  ];
  for (const rel of pages) {
    const text = readRel(rel);
    assert.match(text, /AntdApp\.useApp\(\)/, rel);
    assert.equal(/\bimport\s+\{[^}]*\bmessage\b/.test(text), false, rel);
  }
});

test('Rule 1 spend formatting uses formatInr with no unformatted rupee templates', () => {
  const rupeeTemplate = /`₹\$\{/;
  for (const { file, text } of BUNDLE) {
    assert.equal(rupeeTemplate.test(text), false, file);
  }
  const moneyFiles = [
    'utils/analytics_model.ts',
    'components/RecordTable.tsx',
    'components/ApprovalCard.tsx',
    'components/LedgerTable.tsx',
    'pages/ChatPage.tsx',
    'pages/TrainingReviewPage.tsx',
    'pages/AnalyticsPage.tsx',
  ];
  for (const rel of moneyFiles) {
    assert.match(readRel(rel), /formatInr/, rel);
  }
  assert.match(readRel('utils/analytics_model.ts'), /export function formatSpend/);
});

test('Rule 2 no browser GST arithmetic and no BILL_OF_SUPPLY inference', () => {
  for (const { file, text } of BUNDLE) {
    assert.equal(/const\s+GST\s*=\s*0\.18/.test(text), false, file);
    assert.equal(/\*\s*0\.18\b/.test(text), false, file);
    assert.equal(/\*\s*0\.09\b/.test(text), false, file);
    assert.equal(/documentType\s*=\s*['"]BILL_OF_SUPPLY['"]/.test(text), false, file);
    const stripped = text
      .split('\n')
      .filter((line) => !/not infer|does not infer|never infer|is not inferred/i.test(line))
      .join('\n');
    assert.equal(/infer[^\n]{0,80}BILL_OF_SUPPLY/i.test(stripped), false, file);
  }
});

test('Rule 3 overlay coordinates clamp to [0..1000] and non-raster files skip overlay', () => {
  assert.equal(clampOverlayCoord(-12), OVERLAY_COORD_MIN);
  assert.equal(clampOverlayCoord(1500), OVERLAY_COORD_MAX);
  const boxes = parseStarkOverlayBoxes({
    coordinateSpace: 1000,
    boundingBoxes: {
      vendorName: { ymin: -40, xmin: -10, ymax: 1400, xmax: 1100 },
    },
  });
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].x, 0);
  assert.equal(boxes[0].y, 0);
  assert.ok(boxes[0].width <= 1);
  assert.ok(boxes[0].height <= 1);

  const edit = readRel('pages/RecordEditPage.tsx');
  assert.match(edit, /parseStarkOverlayBoxes/);
  assert.match(edit, /rasterPreview/);
  assert.match(edit, /PDF or spreadsheet/);
  assert.match(edit, /type="info"/);
  assert.match(readRel('utils/ocr_boxes.ts'), /OVERLAY_COORD_MAX = 1000/);
  assert.match(readRel('utils/ocr_boxes.ts'), /clampOverlayCoord/);
});

test('Rule 4 Approve sets approved only; Tally export stays on RecordTable batch buttons', () => {
  const edit = readRel('pages/RecordEditPage.tsx');
  assert.match(edit, /\/api\/invoices\/\$\{id\}\/approve/);
  assert.match(edit, /stored as approved/);
  assert.match(edit, /\(not applied\)/);
  assert.match(edit, /fetchLedgerSuggestions/);
  assert.equal(edit.includes('export-tally'), false);
  assert.equal(/Accept.*ledger/i.test(edit), false);
  const table = readRel('components/RecordTable.tsx');
  assert.match(table, /\/api\/invoices\/export-tally/);
  assert.match(table, /Sync Batch to Tally/);
  assert.match(table, /Download XML/);
  for (const { file, text } of BUNDLE) {
    if (file.endsWith('RecordTable.tsx')) continue;
    assert.equal(text.includes('/api/invoices/export-tally'), false, file);
  }
});

test('Rule 5 optimistic concurrency sends expectedUpdatedAt and 409 keeps the form', () => {
  const edit = readRel('pages/RecordEditPage.tsx');
  assert.match(edit, /expectedUpdatedAt/);
  assert.match(edit, /res\.status === 409/);
  const approveBlock = edit.split('/approve')[1]?.split('status === 403')[0] ?? '';
  const rejectBlock = edit.split('/reject')[1]?.split('status === 403')[0] ?? '';
  assert.equal(approveBlock.includes('applyInvoiceToForm'), false);
  assert.equal(rejectBlock.includes('applyInvoiceToForm'), false);
  assert.match(approveBlock, /Your form was kept/);
  assert.match(edit, /conflict/);
});

test('Rule 6 intake sends source=pwa and ships no client OCR libraries', () => {
  const scanner = readRel('components/CameraScanner.tsx');
  assert.match(scanner, /formData\.append\('source', 'pwa'\)/);
  const pkg = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const banned of ['tesseract.js', 'tesseract', 'pdfjs-dist', 'easyocr', '@xenova/transformers']) {
    assert.equal(deps[banned], undefined, banned);
  }
  for (const { file, text } of BUNDLE) {
    assert.equal(/from ['"]tesseract/i.test(text), false, file);
    assert.equal(/from ['"]pdfjs-dist['"]/.test(text), false, file);
  }
});

test('Rule 7 Chat is W5 /api/chat with hop progress; Policies is not W13 auto-promote', () => {
  const chat = readRel('pages/ChatPage.tsx');
  assert.match(chat, /\/api\/chat/);
  assert.match(chat, /last\.progress/);
  assert.match(chat, /hopsUsed/);
  assert.match(chat, /hopLimitReached/);
  assert.match(chat, /not a WhatsApp send/);
  assert.match(chat, /LibraryCitations/);
  assert.match(readRel('pages/GroundingPage.tsx'), /\/api\/library\/documents/);
  assert.match(readRel('pages/GroundingPage.tsx'), /\/api\/library\/ask/);
  assert.match(readRel('pages/GroundingPage.tsx'), /Library \(Bookworm\)/);
  assert.equal(readRel('pwa_routes.ts').includes('/library'), false);
  const policies = readRel('pages/PoliciesPage.tsx');
  assert.match(policies, /\/api\/policies/);
  assert.match(policies, /StacyConnectCard/);
  assert.match(readRel('api.ts'), /\/api\/stacy\/status/);
  assert.match(readRel('api.ts'), /\/api\/stacy\/qr/);
  assert.match(policies, /not a trust-score promotion/);
  assert.equal(policies.includes('/api/trust'), false);
  assert.equal(policies.includes('POLICY_PROMOTED'), false);
  assert.equal(policies.includes('AUTO_PROMOTE'), false);
  const gates = readRel('pages/GatedAnalysisPage.tsx');
  assert.match(gates, /Pinned AI models/);
  assert.match(gates, /Data folders/);
  assert.match(gates, /Account id/);
  assert.match(gates, /P1 queue depth/);
  assert.match(gates, /GPU affinity/);
  assert.match(gates, /modelAffinityMaxWaitMs/);
  assert.match(gates, /P2 queue depth/);
  assert.match(gates, /not promote-ready/);
  assert.match(gates, /fixture — cannot promote/);
  assert.match(gates, /never skip Ben/);
  assert.match(gates, /Swaps per job/);
  assert.match(gates, /\/api\/observability\/metrics/);
  assert.match(gates, /scripts\/eval_adapter.py/);
  assert.equal(gates.includes('eval_adapter.py --record-promotion'), false);
  assert.equal(gates.includes('localStorage.setItem(SESSION_TOKEN_KEY'), false);
});
