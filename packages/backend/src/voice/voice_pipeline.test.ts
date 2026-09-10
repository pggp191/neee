import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, access } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { VoiceTranscriptionJobSchema } from '@gwen/shared';
import { env } from '../config/env.js';
import {
  assembleWhisperPrompt,
  buildFfmpegArgv,
  buildWhisperArgv,
  derivedWhisperJsonPath,
  FFMPEG_TIMEOUT_MS,
  isConvertibleAudioSource,
  isVoiceVocabCategory,
  isWhatsAppVoiceSource,
  parseVoiceWhisperJson,
  timedOutWhisperTranscript,
  unlinkVoiceTemps,
  WHISPER_MAX_CONCURRENCY,
  WHISPER_PROMPT_MAX_TOKENS,
  WHISPER_TIMEOUT_MS,
} from './voice_pipeline.js';

describe('voice_pipeline W10', () => {
  it('converts ogg/opus to 16 kHz mono WAV via ffmpeg argv (no shell)', () => {
    assert.equal(isWhatsAppVoiceSource('wa_note.ogg'), true);
    assert.equal(isWhatsAppVoiceSource('wa_note.opus'), true);
    assert.equal(isConvertibleAudioSource('clip.mp3'), true);
    assert.equal(isConvertibleAudioSource('clip.aac'), true);
    assert.equal(isWhatsAppVoiceSource('scan.jpg'), false);

    const wav = 'C:\\Windows\\Temp\\gwen-voice.wav';
    const argv = buildFfmpegArgv('C:\\uploads\\voice\\note.ogg', wav);
    assert.deepEqual(argv, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'C:\\uploads\\voice\\note.ogg',
      '-ac',
      '1',
      '-ar',
      '16000',
      wav,
    ]);
    assert.equal(FFMPEG_TIMEOUT_MS, 15_000);
    assert.ok(env.FFMPEG_TIMEOUT_MS >= FFMPEG_TIMEOUT_MS);
  });

  it('invokes infra/bin/whisper/whisper.exe with --prompt from vocabulary', () => {
    const binaryPath = env.WHISPER_BIN_PATH;
    const modelPath = env.WHISPER_MODEL_PATH;
    const wavPath = 'C:\\Windows\\Temp\\gwen-voice.wav';
    const prompt = 'Sharma Logistics Moradabad brass GSTIN';
    const argv = [binaryPath, ...buildWhisperArgv(modelPath, wavPath, prompt)];
    assert.deepEqual(argv, [
      binaryPath,
      '-m',
      modelPath,
      '-f',
      wavPath,
      '--output-json',
      '--prompt',
      prompt,
    ]);
    assert.match(binaryPath.replaceAll('\\', '/'), /infra\/bin\/whisper\/(whisper|main)\.exe$/);
    assert.equal(WHISPER_TIMEOUT_MS, 60_000);
    assert.ok(env.WHISPER_TIMEOUT_MS >= WHISPER_TIMEOUT_MS);
    assert.equal(WHISPER_MAX_CONCURRENCY, 1);
  });

  it('caps Whisper --prompt at 200 tokens and prefers vendor/brass/GSTIN categories', () => {
    assert.equal(isVoiceVocabCategory('vendor'), true);
    assert.equal(isVoiceVocabCategory('Moradabad-brass'), true);
    assert.equal(isVoiceVocabCategory('gstin'), true);
    assert.equal(isVoiceVocabCategory('greeting'), false);

    const many = Array.from({ length: 300 }, (_, i) => `term${i}`);
    const prompt = assembleWhisperPrompt(many);
    assert.ok(prompt.split(/\s+/).length <= WHISPER_PROMPT_MAX_TOKENS);
    assert.equal(assembleWhisperPrompt(['Sharma', 'GSTIN 09ABCDE1234F1Z5']).includes('Sharma'), true);
  });

  it('parses segment confidences from whisper.cpp JSON', () => {
    const parsed = parseVoiceWhisperJson(
      JSON.stringify({
        text: 'challan 120 set',
        segments: [
          { text: 'challan', confidence: 0.9 },
          { text: '120 set', confidence: 0.7 },
        ],
      }),
    );
    assert.equal(parsed.text, 'challan 120 set');
    assert.equal(parsed.confidence, 0.8);
  });

  it('unlinks temporary wav/json in a finally-equivalent helper', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'gwen-voice-tmp-'));
    const wav = path.join(dir, 'gwen-voice.wav');
    const json = derivedWhisperJsonPath(wav);
    await writeFile(wav, 'wav');
    await writeFile(json, '{}');
    await unlinkVoiceTemps([wav, json]);
    await assert.rejects(() => access(wav));
    await assert.rejects(() => access(json));
    await rm(dir, { recursive: true, force: true });
  });

  it('parses VoiceTranscriptionJobSchema without treating a transcript as an approval', () => {
    const job = VoiceTranscriptionJobSchema.parse({
      sourcePath: '/uploads/voice/wa_note.ogg',
      extraTerms: ['Sharma Logistics'],
    });
    assert.equal(job.sourcePath.endsWith('.ogg'), true);
    assert.deepEqual(job.extraTerms, ['Sharma Logistics']);
  });

  it('returns an empty timed-out transcript (never an approval)', () => {
    const timed = timedOutWhisperTranscript('./uploads/voice/corrupt.ogg');
    assert.equal(timed.timedOut, true);
    assert.equal(timed.transcript, '');
    assert.equal(timed.uncertain, true);
  });

  it('tree-kills hung ffmpeg/whisper with taskkill /T /F on Windows', () => {
    const src = readFileSync(new URL('./process_manager.ts', import.meta.url), 'utf8');
    assert.match(src, /taskkill/);
    assert.match(src, /'\/T'/);
    assert.match(src, /'\/F'/);
    assert.match(src, /execFileTracked/);
    assert.equal(src.includes('detached: true'), false);
  });
});
