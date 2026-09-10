import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  InboundBurstSchema,
  classifyWaMediaMime,
  isFinancialIntentText,
} from '@gwen/shared';
import { detectWaMedia, sniffWaMagic } from './wa_inbound.js';

function padded(header: Buffer): Buffer {
  return Buffer.concat([header, Buffer.alloc(4100)]);
}

const jpeg = padded(
  Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00,
  ]),
);
const png = padded(
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
);
const pdf = padded(Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n'));
const ogg = padded(Buffer.from('OggS'));

describe('classifyWaMediaMime', () => {
  it('maps camera photos and screenshots to the image lane', () => {
    assert.equal(classifyWaMediaMime('image/jpeg'), 'image');
    assert.equal(classifyWaMediaMime('image/png'), 'image');
  });

  it('maps vendor PDFs to the pdf lane, not VL by filename', () => {
    assert.equal(classifyWaMediaMime('application/pdf'), 'pdf');
  });

  it('maps voice notes to audio', () => {
    assert.equal(classifyWaMediaMime('audio/ogg'), 'audio');
    assert.equal(classifyWaMediaMime('audio/opus'), 'audio');
  });

  it('rejects unknown bytes instead of trusting application/octet-stream', () => {
    assert.equal(classifyWaMediaMime('application/octet-stream'), 'rejected');
  });
});

describe('detectWaMedia (magic bytes)', () => {
  it('detects JPEG / PNG / PDF from bytes, not from a file name', async () => {
    assert.equal((await detectWaMedia(jpeg)).lane, 'image');
    assert.equal((await detectWaMedia(png)).lane, 'image');
    assert.equal((await detectWaMedia(pdf)).mime, 'application/pdf');
    assert.equal((await detectWaMedia(pdf)).lane, 'pdf');
    assert.equal((await detectWaMedia(ogg)).lane, 'audio');
    assert.equal(sniffWaMagic(ogg)?.lane, 'audio');
  });

  it('rejects ELF / MZ binaries and generic zip that is not xlsx', async () => {
    const elf = padded(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
    const exe = padded(Buffer.from([0x4d, 0x5a, 0x90, 0x00]));
    const zip = padded(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    assert.equal((await detectWaMedia(elf)).lane, 'rejected');
    assert.equal((await detectWaMedia(exe)).lane, 'rejected');
    assert.equal((await detectWaMedia(zip)).lane, 'rejected');
  });

  it('does not throw on truncated WhatsApp bytes', async () => {
    const truncated = await detectWaMedia(Buffer.from([0xff, 0xd8]));
    assert.equal(truncated.lane, 'rejected');
  });
});

describe('WhatsApp burst contract (text + stub + voice)', () => {
  it('assembles one turn without OCR fields or totals', () => {
    const burst = InboundBurstSchema.parse({
      contactKey: '919876543210@s.whatsapp.net',
      items: [
        { kind: 'text', body: '120 set gift collection satish', receivedAt: '2026-08-26T09:07:00.000Z' },
        {
          kind: 'document',
          intakeJobId: '11111111-1111-4111-8111-111111111111',
          mimeType: 'image/jpeg',
          originalPath: './uploads/documents/wa_challan.jpg',
          receivedAt: '2026-08-26T09:07:01.000Z',
        },
        {
          kind: 'voice',
          transcript: '',
          sourcePath: './uploads/voice/wa_note.ogg',
          timedOut: true,
          receivedAt: '2026-08-26T09:07:02.000Z',
        },
      ],
    });
    assert.equal(burst.items.length, 3);
    assert.equal(
      burst.items.some((item) => 'totalAmount' in item || 'extractedData' in item),
      false,
    );
  });
});

describe('isFinancialIntentText', () => {
  it('treats a balance / statement / kitna question as financial HITL', () => {
    assert.equal(isFinancialIntentText('kitna baki hai'), true);
    assert.equal(isFinancialIntentText('what is my outstanding balance'), true);
    assert.equal(isFinancialIntentText('please send the statement'), true);
  });

  it('does not treat an order quantity as a ledger disclosure', () => {
    assert.equal(isFinancialIntentText('120 set gift collection satish'), false);
    assert.equal(isFinancialIntentText('Pvd me hai'), false);
    assert.equal(isFinancialIntentText('6 set'), false);
  });
});
