import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WhisperTranscript } from '@gwen/shared';
import {
  ingestWaMediaBuffer,
  type WaMediaIngestPorts,
} from './media_ingest.js';

const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const now = new Date('2026-08-28T00:00:00.000Z');

function transcript(partial: Partial<WhisperTranscript> = {}): WhisperTranscript {
  return {
    sourcePath: partial.sourcePath ?? './uploads/voice/wa_note.ogg',
    transcript: partial.transcript ?? 'challan 120 set',
    timedOut: partial.timedOut ?? false,
    overallConfidence: partial.overallConfidence ?? 0.9,
    uncertain: partial.uncertain ?? false,
  };
}

function ports(overrides: Partial<WaMediaIngestPorts> = {}): WaMediaIngestPorts & {
  transcribed: string[];
  enqueued: string[];
  rejected: string[];
  persisted: string[];
} {
  const transcribed: string[] = [];
  const enqueued: string[] = [];
  const rejected: string[] = [];
  const persisted: string[] = [];
  return {
    transcribed,
    enqueued,
    rejected,
    persisted,
    detect: async () => ({ mime: 'application/octet-stream', lane: 'rejected', ext: '' }),
    persist: async (filePath) => {
      persisted.push(filePath);
    },
    transcribe: async (sourcePath) => {
      transcribed.push(sourcePath);
      return transcript({ sourcePath });
    },
    enqueueDocument: async (input) => {
      enqueued.push(input.originalPath);
      return { jobId: '11111111-1111-4111-8111-111111111111' };
    },
    rejectUnsupported: async (input) => {
      rejected.push(input.mime);
    },
    ...overrides,
  };
}

describe('ingestWaMediaBuffer (W3)', () => {
  it('transcribes voice before returning the burst item (W10 before the turn)', async () => {
    let transcribeFinished = false;
    const result = await ingestWaMediaBuffer(
      { bytes: jpegHeader, contactKey: '+9198', extraTerms: ['Sharma'], receivedAt: now },
      ports({
        detect: async () => ({ mime: 'audio/ogg', lane: 'audio', ext: '.ogg' }),
        transcribe: async (sourcePath) => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          transcribeFinished = true;
          return transcript({ sourcePath, transcript: '120 set gift', timedOut: false });
        },
      }),
    );
    assert.equal(transcribeFinished, true);
    assert.equal(result.outcome, 'voice');
    if (result.outcome !== 'voice') return;
    assert.equal(result.item.kind, 'voice');
    assert.equal(result.item.transcript, '120 set gift');
    assert.equal(result.item.timedOut, false);
    assert.equal('totalAmount' in result.item, false);
  });

  it('joins documents as W1 stubs (intakeJobId + MIME), never OCR totals', async () => {
    const fake = ports({
      detect: async () => ({ mime: 'image/jpeg', lane: 'image', ext: '.jpg' }),
    });
    const result = await ingestWaMediaBuffer(
      { bytes: jpegHeader, contactKey: '+9198', declaredMime: 'image/png', receivedAt: now },
      fake,
    );
    assert.equal(result.outcome, 'document');
    if (result.outcome !== 'document') return;
    assert.equal(result.item.kind, 'document');
    assert.equal(result.item.intakeJobId, '11111111-1111-4111-8111-111111111111');
    assert.equal(result.item.mimeType, 'image/jpeg');
    assert.equal(fake.transcribed.length, 0);
    assert.equal(fake.enqueued.length, 1);
    assert.equal('extractedData' in result.item, false);
    assert.equal('totalAmount' in result.item, false);
  });

  it('audits unsupported MIME instead of trusting Baileys Content-Type', async () => {
    const fake = ports();
    const result = await ingestWaMediaBuffer(
      { bytes: Buffer.from('not a file'), contactKey: '+9198', declaredMime: 'image/jpeg' },
      fake,
    );
    assert.equal(result.outcome, 'rejected');
    assert.deepEqual(fake.rejected, ['application/octet-stream']);
    assert.equal(fake.enqueued.length, 0);
    assert.equal(fake.transcribed.length, 0);
  });

  it('still returns a voice stub when Whisper times out (contact is not left silent)', async () => {
    const result = await ingestWaMediaBuffer(
      { bytes: jpegHeader, contactKey: '+9198', receivedAt: now },
      ports({
        detect: async () => ({ mime: 'audio/ogg', lane: 'audio', ext: '.ogg' }),
        transcribe: async (sourcePath) =>
          transcript({ sourcePath, transcript: '', timedOut: true, uncertain: true, overallConfidence: null }),
      }),
    );
    assert.equal(result.outcome, 'voice');
    if (result.outcome !== 'voice') return;
    assert.equal(result.item.timedOut, true);
    assert.equal(result.item.transcript, '');
  });
});
