import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyBrowseFile,
  clientIntakeBlockReason,
  MAX_FILE_SIZE_BYTES,
} from './ingest_accept.ts';

function fakeFile(name: string, type: string, size = 128): File {
  return new File([new Uint8Array(size)], name, { type });
}

test('classifies intake previews without claiming magic-byte authority', () => {
  assert.equal(classifyBrowseFile(fakeFile('a.jpg', 'image/jpeg')), 'image');
  assert.equal(classifyBrowseFile(fakeFile('bill.PDF', 'application/pdf')), 'pdf');
  assert.equal(classifyBrowseFile(fakeFile('books.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')), 'xlsx');
  assert.equal(classifyBrowseFile(fakeFile('rows.csv', 'text/csv')), 'csv');
});

test('blocks .xls, HEIC, audio, and oversized files on the client as UX only', () => {
  assert.match(clientIntakeBlockReason(fakeFile('old.xls', 'application/vnd.ms-excel')) ?? '', /xls/);
  assert.equal(clientIntakeBlockReason(fakeFile('ok.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')), null);
  assert.match(clientIntakeBlockReason(fakeFile('scan.heic', 'image/heic')) ?? '', /HEIC/);
  assert.match(clientIntakeBlockReason(fakeFile('note.ogg', 'audio/ogg')) ?? '', /W10/);
  const huge = fakeFile('big.pdf', 'application/pdf', MAX_FILE_SIZE_BYTES + 1);
  assert.match(clientIntakeBlockReason(huge) ?? '', /MB/);
  assert.equal(clientIntakeBlockReason(fakeFile('empty.pdf', 'application/pdf', 0))?.includes('Empty'), true);
});
