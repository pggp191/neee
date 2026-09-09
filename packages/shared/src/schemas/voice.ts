import { z } from 'zod';

export const WhisperTranscriptSchema = z.object({
  sourcePath: z.string().min(1),
  transcript: z.string(),
  timedOut: z.boolean(),
  overallConfidence: z.number().min(0).max(1).nullable(),
  uncertain: z.boolean(),
});

export type WhisperTranscript = z.infer<typeof WhisperTranscriptSchema>;

/** W10 job into the voice pipeline. A spoken figure is never an approval. */
export const VoiceTranscriptionJobSchema = z.object({
  sourcePath: z.string().min(1),
  extraTerms: z.array(z.string()).default([]),
  contactKey: z.string().min(1).optional(),
});

export type VoiceTranscriptionJob = z.infer<typeof VoiceTranscriptionJobSchema>;
