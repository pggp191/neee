/**
 * W10 compatibility barrel. Canonical ffmpeg / whisper.cpp / PID tracking lives in `voice/`.
 * Stacy and Fastify drain the same set — do not re-open a second process table here.
 */
export {
  derivedWhisperJsonPath,
  buildWhisperArgv,
  drainVoiceProcesses,
  VoiceWhisperTool,
} from '../voice/voice_pipeline.js';
export { parseVoiceWhisperJson as parseWhisperJson } from '../voice/whisper_pipeline.js';
