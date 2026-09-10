import { z } from 'zod';

/** File 12: 3 misses in this many uses auto-disables the template. */
export const TEMPLATE_OUTCOME_WINDOW = 20;
export const TEMPLATE_MIN_ANCHOR_MATCHES = 2;
export const TEMPLATE_MAX_FAILURES = 3;

export const LayoutSourceKindSchema = z.enum(['PDF_TEXT_LAYER', 'ROI_CROP']);

export const TemplateFieldBoxSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive(),
  height: z.number().positive(),
});

export const LayoutTemplateOutcomeSchema = z.enum(['ok', 'miss']);

export const LayoutTemplateApplyDecisionSchema = z.object({
  apply: z.boolean(),
  reason: z.enum([
    'disabled_flag',
    'inactive_row',
    'short_anchors',
    'kind_mismatch',
    'apply',
  ]),
});

export type LayoutSourceKind = z.infer<typeof LayoutSourceKindSchema>;
export type TemplateFieldBox = z.infer<typeof TemplateFieldBoxSchema>;
export type LayoutTemplateOutcome = z.infer<typeof LayoutTemplateOutcomeSchema>;
export type LayoutTemplateApplyDecision = z.infer<typeof LayoutTemplateApplyDecisionSchema>;
