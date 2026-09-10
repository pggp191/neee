/**
 * W10 barrel. Implementation lives in audio_processor / process_manager /
 * vocabulary / whisper_pipeline so the handover layout matches the runtime.
 */
export {
  FFMPEG_TIMEOUT_MS,
  buildFfmpegArgv,
  convertAudioToWav,
  derivedWhisperJsonPath,
  isConvertibleAudioSource,
  isWhatsAppVoiceSource,
} from './audio_processor.js';
export {
  drainVoicePipeline,
  drainVoiceProcesses,
  execFileTracked,
  trackChildProcess,
  treeKill,
  unlinkVoiceTemps,
  WHISPER_MAX_CONCURRENCY,
  WHISPER_TIMEOUT_MS,
  withWhisperLock,
} from './process_manager.js';
export {
  assembleWhisperPrompt,
  buildWhisperPrompt,
  isVoiceVocabCategory,
  loadVoiceVocabularyPrompt,
  tokenCount,
  VOICE_VOCAB_CATEGORIES,
  WHISPER_PROMPT_MAX_TOKENS,
} from './vocabulary.js';
export {
  buildWhisperArgv,
  parseVoiceWhisperJson,
  timedOutWhisperTranscript,
  transcribeVoiceNote,
  VoiceWhisperTool,
} from './whisper_pipeline.js';
