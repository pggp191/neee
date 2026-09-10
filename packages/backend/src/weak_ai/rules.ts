import { findGstins, GSTIN_REGEX } from '@gwen/shared';

/** Indian PAN. Format only — not a proof the PAN exists. */
export const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** Indian IFSC. Format only. */
export const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/** HSN/SAC: 4, 6, or 8 digits. Format only. */
export const HSN_REGEX = /^\d{4}(\d{2})?(\d{2})?$/;

export type Tier0Keyword = 'STOP' | 'BALANCE';

/**
 * Tier 0 is format, never meaning. A GSTIN-shaped string is not a vendor.
 * Keyword hits are commands for routing, not WhatsApp answers.
 */
export function gstinHits(text: string): string[] {
  return findGstins(text).filter((hit) => GSTIN_REGEX.test(hit));
}

export function looksLikePan(token: string): boolean {
  return PAN_REGEX.test(token.trim().toUpperCase());
}

export function looksLikeIfsc(token: string): boolean {
  return IFSC_REGEX.test(token.trim().toUpperCase());
}

export function looksLikeHsn(token: string): boolean {
  return HSN_REGEX.test(token.trim());
}

/** Exact-word commands. BALANCE is financial routing, never a disclosed figure. */
export function exactKeywordCommand(text: string): Tier0Keyword | null {
  const trimmed = text.trim();
  if (/^stop$/i.test(trimmed)) return 'STOP';
  if (/^balance$/i.test(trimmed)) return 'BALANCE';
  return null;
}
