import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mimeDeclaredVsDetected, routeIntakeMime } from './mime_router.js';

function padded(header: Buffer): Buffer {
  return Buffer.concat([header, Buffer.alloc(4100)]);
}

const jpeg = padded(
  Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00,
  ]),
);

describe('routeIntakeMime', () => {
  it('never sends application/pdf to the vision lane', () => {
    const route = routeIntakeMime('application/pdf', Buffer.from('%PDF-1.7\n'));
    assert.equal(route.action, 'pdf');
    assert.notEqual(route.action, 'vision');
  });

  it('sends images to vision and xlsx to the CPU spreadsheet lane', () => {
    assert.equal(routeIntakeMime('image/jpeg', jpeg).action, 'vision');
    assert.equal(
      routeIntakeMime(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        Buffer.from('PK'),
      ).action,
      'xlsx',
    );
    assert.equal(routeIntakeMime('text/csv', Buffer.from('a,b\n1,2\n3,4\n')).action, 'csv');
  });

  it('does not trust an unknown MIME as a born-digital PDF', () => {
    assert.equal(routeIntakeMime('application/octet-stream', Buffer.from([0x00, 0x01, 0x02])).action, 'reject');
  });

  it('refuses legacy OLE .xls instead of evaluating formulas', () => {
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    assert.equal(routeIntakeMime('application/vnd.ms-excel', ole).action, 'xls_unsupported');
  });
});

describe('declared vs detected MIME', () => {
  it('flags a Content-Type that does not match magic bytes', () => {
    assert.equal(mimeDeclaredVsDetected('application/pdf', 'image/jpeg'), true);
    assert.equal(mimeDeclaredVsDetected('image/jpeg; charset=binary', 'image/jpeg'), false);
    assert.equal(mimeDeclaredVsDetected(undefined, 'image/jpeg'), false);
  });
});
