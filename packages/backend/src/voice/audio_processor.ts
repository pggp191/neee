import { env } from '../config/env.js';
import { execFileTracked } from './process_manager.js';

export const FFMPEG_TIMEOUT_MS = 15_000;

export function isWhatsAppVoiceSource(filePath: string): boolean {
  return /\.(ogg|opus|oga)$/i.test(filePath);
}

export function isConvertibleAudioSource(filePath: string): boolean {
  return /\.(ogg|opus|oga|mp3|aac|m4a|wav)$/i.test(filePath);
}

export function derivedWhisperJsonPath(wavPath: string): string {
  return wavPath.replace(/\.wav$/i, '.json');
}

/**
 * ffmpeg argv after the binary. 16 kHz mono WAV. Never a shell string.
 */
export function buildFfmpegArgv(sourcePath: string, wavPath: string): string[] {
  return [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    sourcePath,
    '-ac',
    '1',
    '-ar',
    '16000',
    wavPath,
  ];
}

export async function convertAudioToWav(sourcePath: string, wavPath: string): Promise<void> {
  await execFileTracked(
    env.FFMPEG_BIN_PATH,
    buildFfmpegArgv(sourcePath, wavPath),
    env.FFMPEG_TIMEOUT_MS,
  );
}
