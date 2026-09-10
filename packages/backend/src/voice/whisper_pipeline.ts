import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  VoiceTranscriptionJobSchema,
  WhisperTranscriptSchema,
  type VoiceTranscriptionJob,
  type WhisperTranscript,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { sendDirectTelegramAlert } from '../telegram/bot_api.js';
import { convertAudioToWav, derivedWhisperJsonPath } from './audio_processor.js';
import {
  execFileTracked,
  unlinkVoiceTemps,
  WHISPER_MAX_CONCURRENCY,
  WHISPER_TIMEOUT_MS,
  withWhisperLock,
} from './process_manager.js';
import { buildWhisperPrompt } from './vocabulary.js';

export { WHISPER_TIMEOUT_MS };

export function timedOutWhisperTranscript(sourcePath: string): WhisperTranscript {
  return WhisperTranscriptSchema.parse({
    sourcePath,
    transcript: '',
    timedOut: true,
    overallConfidence: null,
    uncertain: true,
  });
}
export { WHISPER_MAX_CONCURRENCY };

/**
 * whisper.cpp argv after `infra/bin/whisper/whisper.exe`.
 * `--prompt` omitted when empty so we do not pass a trailing injection point.
 */
export function buildWhisperArgv(modelPath: string, wavPath: string, prompt = ''): string[] {
  const args = ['-m', modelPath, '-f', wavPath, '--output-json'];
  if (prompt) args.push('--prompt', prompt);
  return args;
}

export function parseVoiceWhisperJson(stdout: string): { text: string; confidence: number | null } {
  try {
    const parsed = JSON.parse(stdout) as {
      transcription?: string;
      text?: string;
      segments?: Array<{ text?: string; confidence?: number; p?: number }>;
    };
    const text =
      parsed.text ??
      parsed.transcription ??
      (parsed.segments ?? []).map((seg) => seg.text ?? '').join(' ').trim();
    const confidences = (parsed.segments ?? [])
      .map((seg) => seg.confidence ?? seg.p)
      .filter((value): value is number => typeof value === 'number');
    const confidence =
      confidences.length > 0
        ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length
        : null;
    return { text, confidence };
  } catch {
    return { text: stdout.trim(), confidence: null };
  }
}

async function parseWhisperOutput(
  stdout: string,
  jsonPath: string,
): Promise<{ text: string; confidence: number | null }> {
  const trimmed = stdout.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseVoiceWhisperJson(trimmed);
  }
  try {
    const fromFile = await readFile(jsonPath, 'utf8');
    return parseVoiceWhisperJson(fromFile);
  } catch {
    return parseVoiceWhisperJson(trimmed);
  }
}

/**
 * W10: WhatsApp voice note → ffmpeg 16 kHz mono WAV → whisper.cpp → transcript.
 * Source audio is kept (VOICE_RETENTION_DAYS). Derived WAV/JSON unlinked in `finally`.
 * A spoken figure is never an approval.
 */
export async function transcribeVoiceNote(
  sourcePath: string,
  extraTerms: string[] = [],
): Promise<WhisperTranscript> {
  return withWhisperLock(async () => {
    const wavPath = path.join(os.tmpdir(), `gwen-voice-${randomUUID()}.wav`);
    const jsonPath = derivedWhisperJsonPath(wavPath);
    try {
      await convertAudioToWav(sourcePath, wavPath);

      const prompt = await buildWhisperPrompt(extraTerms);
      const args = buildWhisperArgv(env.WHISPER_MODEL_PATH, wavPath, prompt);
      const { stdout } = await execFileTracked(env.WHISPER_BIN_PATH, args, env.WHISPER_TIMEOUT_MS);
      const parsed = await parseWhisperOutput(stdout, jsonPath);
      return WhisperTranscriptSchema.parse({
        sourcePath,
        transcript: parsed.text,
        timedOut: false,
        overallConfidence: parsed.confidence,
        uncertain: parsed.confidence !== null && parsed.confidence < env.WHISPER_MIN_CONFIDENCE,
      });
    } catch (err) {
      await db
        .insert(auditLogs)
        .values({
          action: 'WHISPER_TIMEOUT_OR_FAIL',
          actor: 'voice_pipeline',
          metadata: { sourcePath, error: err instanceof Error ? err.message : String(err) },
        })
        .catch(() => undefined);
      await sendDirectTelegramAlert(
        '🚨 *Voice transcription failed*\nA voice note timed out or ffmpeg/whisper could not run. The contact was not left as an approval.',
      );
      return timedOutWhisperTranscript(sourcePath);
    } finally {
      await unlinkVoiceTemps([wavPath, jsonPath]);
    }
  });
}

export class VoiceWhisperTool {
  public static async transcribe(
    sourcePath: string,
    extraTerms: string[] = [],
  ): Promise<WhisperTranscript> {
    const job = VoiceTranscriptionJobSchema.parse({ sourcePath, extraTerms });
    return transcribeVoiceNote(job.sourcePath, job.extraTerms);
  }

  public static async transcribeJob(job: VoiceTranscriptionJob): Promise<WhisperTranscript> {
    const parsed = VoiceTranscriptionJobSchema.parse(job);
    return transcribeVoiceNote(parsed.sourcePath, parsed.extraTerms);
  }
}
