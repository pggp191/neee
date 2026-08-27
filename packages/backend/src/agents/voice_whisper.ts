import { execFile, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WhisperTranscriptSchema, type WhisperTranscript } from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { buildWhisperPrompt } from '../memory/vocabulary.js';
import { sendDirectTelegramAlert } from '../telegram/bot_api.js';

const trackedPids = new Set<number>();
let whisperLock: Promise<void> = Promise.resolve();

/** whisper.cpp JSON sidecar sits beside the WAV with the extension swapped. */
export function derivedWhisperJsonPath(wavPath: string): string {
  return wavPath.replace(/\.wav$/i, '.json');
}

/**
 * execFile argv after the binary. W10: array only, never a shell string.
 * `--prompt` is omitted when empty so we do not pass a trailing blank injection point.
 */
export function buildWhisperArgv(modelPath: string, wavPath: string, prompt = ''): string[] {
  const args = ['-m', modelPath, '-f', wavPath, '--output-json'];
  if (prompt) args.push('--prompt', prompt);
  return args;
}

function track(child: ChildProcess): void {
  if (child.pid) trackedPids.add(child.pid);
  child.on('exit', () => {
    if (child.pid) trackedPids.delete(child.pid);
  });
}

function execFileTracked(
  bin: string,
  args: string[],
  timeout: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      {
        timeout,
        windowsHide: true,
        killSignal: 'SIGKILL',
      },
      (error, stdout, stderr) => {
        if (error) {
          if (child.pid) void treeKill(child.pid);
          reject(Object.assign(error, { stdout, stderr }));
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
    track(child);
  });
}

async function treeKill(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true }, () =>
        resolve(),
      );
    });
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
}

export async function drainVoiceProcesses(): Promise<void> {
  const pids = [...trackedPids];
  await Promise.all(pids.map((pid) => treeKill(pid)));
  await new Promise((resolve) => setTimeout(resolve, env.WHISPER_KILL_GRACE_MS));
  await Promise.all([...trackedPids].map((pid) => treeKill(pid)));
}

async function withWhisperLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = whisperLock;
  let release: () => void = () => undefined;
  whisperLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

export class VoiceWhisperTool {
  public static async transcribe(
    sourcePath: string,
    extraTerms: string[] = [],
  ): Promise<WhisperTranscript> {
    return withWhisperLock(async () => {
      const wavPath = path.join(os.tmpdir(), `gwen-whisper-${randomUUID()}.wav`);
      const jsonPath = derivedWhisperJsonPath(wavPath);
      try {
        await execFileTracked(
          env.FFMPEG_BIN_PATH,
          ['-y', '-i', sourcePath, '-ac', '1', '-ar', '16000', wavPath],
          env.FFMPEG_TIMEOUT_MS,
        );

        const prompt = await buildWhisperPrompt(extraTerms);
        const args = buildWhisperArgv(env.WHISPER_MODEL_PATH, wavPath, prompt);
        const { stdout } = await execFileTracked(env.WHISPER_BIN_PATH, args, env.WHISPER_TIMEOUT_MS);
        const parsed = await parseWhisperOutput(stdout, jsonPath);
        return WhisperTranscriptSchema.parse({
          sourcePath,
          transcript: parsed.text,
          timedOut: false,
          overallConfidence: parsed.confidence,
          uncertain:
            parsed.confidence !== null && parsed.confidence < env.WHISPER_MIN_CONFIDENCE,
        });
      } catch (err) {
        await db.insert(auditLogs).values({
          action: 'WHISPER_TIMEOUT_OR_FAIL',
          actor: 'voice_whisper',
          metadata: { sourcePath, error: err instanceof Error ? err.message : String(err) },
        });
        await sendDirectTelegramAlert(
          '🚨 *Voice transcription failed*\nA voice note timed out or ffmpeg/whisper could not run. The contact was not left as an approval.',
        );
        return WhisperTranscriptSchema.parse({
          sourcePath,
          transcript: '',
          timedOut: true,
          overallConfidence: null,
          uncertain: true,
        });
      } finally {
        await unlink(wavPath).catch(() => undefined);
        await unlink(jsonPath).catch(() => undefined);
      }
    });
  }
}

export function parseWhisperJson(stdout: string): { text: string; confidence: number | null } {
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
    return parseWhisperJson(trimmed);
  }
  try {
    const fromFile = await readFile(jsonPath, 'utf8');
    return parseWhisperJson(fromFile);
  } catch {
    return parseWhisperJson(trimmed);
  }
}
