import { z } from 'zod';

export const WhisperTranscriptSchema = z.object({
  sourcePath: z.string().min(1),
  transcript: z.string(),
  timedOut: z.boolean(),
  overallConfidence: z.number().min(0).max(1).nullable(),
  uncertain: z.boolean(),
});

export type WhisperTranscript = z.infer<typeof WhisperTranscriptSchema>;
