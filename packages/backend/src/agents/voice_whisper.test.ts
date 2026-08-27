import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { env } from '../config/env.js';
import {
  buildWhisperArgv,
  derivedWhisperJsonPath,
  parseWhisperJson,
} from './voice_whisper.js';

describe('whisper.cpp Windows argv (W10)', () => {
  it('builds [binary, -m, model, -f, wav, --output-json] plus a capped --prompt', () => {
    const binaryPath = env.WHISPER_BIN_PATH;
    const modelPath = './infra/bin/whisper/ggml-small.bin';
    const wavPath = 'C:\\Windows\\Temp\\gwen-whisper-test.wav';
    const prompt = 'Challan Bilty GSTIN';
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
  });

  it('omits --prompt when vocabulary is empty', () => {
    assert.deepEqual(buildWhisperArgv('m.bin', 'a.wav', ''), ['-m', 'm.bin', '-f', 'a.wav', '--output-json']);
  });

  it('pins ffmpeg / whisper timeouts from env defaults', () => {
    assert.equal(env.FFMPEG_TIMEOUT_MS >= 15_000, true);
    assert.equal(env.WHISPER_TIMEOUT_MS >= 60_000, true);
  });

  it('derives the JSON sidecar next to the WAV for finally-unlink', () => {
    assert.equal(
      derivedWhisperJsonPath('C:\\tmp\\gwen-whisper-abc.wav'),
      'C:\\tmp\\gwen-whisper-abc.json',
    );
  });
});

describe('parseWhisperJson', () => {
  it('reads text and mean segment confidence', () => {
    const parsed = parseWhisperJson(
      JSON.stringify({
        text: '120 set gift',
        segments: [
          { text: '120 set', confidence: 0.9 },
          { text: 'gift', confidence: 0.7 },
        ],
      }),
    );
    assert.equal(parsed.text, '120 set gift');
    assert.equal(parsed.confidence, 0.8);
  });

  it('falls back to stdout text when the sidecar is not JSON', () => {
    const parsed = parseWhisperJson('plain transcript');
    assert.equal(parsed.text, 'plain transcript');
    assert.equal(parsed.confidence, null);
  });
});
