import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { ADMIN_ONLY_PATHS, PWA_PATHS, pageTitle, selectedMenuKey, stripSearchParam } from '../pwa_routes.ts';

const src = dirname(fileURLToPath(import.meta.url));

test('session JWT lives in sessionStorage, never localStorage or X-Gwen-Role', () => {
  const api = readFileSync(join(src, '../api.ts'), 'utf8');
  assert.match(api, /sessionStorage\.setItem\(TOKEN_KEY/);
  assert.equal(api.includes('localStorage.setItem(TOKEN_KEY'), false);
  assert.equal(api.includes('X-Gwen-Role'), false);
});

test('canonical routes match CLAUDE.md surfaces; admin-only is policies/training/gates', () => {
  assert.deepEqual(
    Object.values(PWA_PATHS),
    [
      '/',
      '/scan',
      '/analytics',
      '/compose',
      '/chat',
      '/grounding',
      '/policies',
      '/training-review',
      '/gates',
    ],
  );
  assert.deepEqual([...ADMIN_ONLY_PATHS], ['/policies', '/training-review', '/gates']);
  assert.equal(selectedMenuKey('/invoices/abc'), '/');
  assert.equal(pageTitle('/scan'), 'Gwen Control — Ingest');
});

test('magic-link token is stripped from the query string after capture', () => {
  assert.equal(stripSearchParam('?token=abc&job=1', 'token'), '?job=1');
  assert.equal(stripSearchParam('token=abc', 'token'), '');
  assert.equal(stripSearchParam('?job=1', 'token'), '?job=1');
});

test('spend formatter import is formatInr, not a toFixed rupee template', () => {
  const model = readFileSync(join(src, 'analytics_model.ts'), 'utf8');
  assert.match(model, /formatInr/);
  assert.equal(model.includes('₹${'), false);
});
