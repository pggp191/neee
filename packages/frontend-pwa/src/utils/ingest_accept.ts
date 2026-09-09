/**
 * Client-side intake hints for CameraScanner.
 * Fastify still routes on magic bytes (`file-type`). This file never decides
 * PDF_TEXT vs PDF_SCAN vs VISION, never parses xlsx, and never invents boxes.
 */

/** Matches Fastify `MAX_FILE_SIZE_MB` default. The server is still the gate. */
export const MAX_FILE_SIZE_MB = 15;
export const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;

export const BROWSE_ACCEPT =
  'image/jpeg,image/png,image/webp,image/gif,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,.pdf,.xlsx,.csv';

export const CSV_PREVIEW_CHARS = 32_768;

export type BrowseKind = 'image' | 'pdf' | 'csv' | 'xlsx' | 'other';

export function classifyBrowseFile(file: File): BrowseKind {
  if (file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/i.test(file.name)) return 'image';
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf';
  if (file.type === 'text/csv' || /\.csv$/i.test(file.name)) return 'csv';
  if (
    file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    /\.xlsx$/i.test(file.name)
  ) {
    return 'xlsx';
  }
  return 'other';
}

/** UX-only. Returning null does not authorise the upload — Fastify still 415s unknown bytes. */
export function clientIntakeBlockReason(file: File): string | null {
  if (file.size <= 0) return 'Empty file. Nothing to enqueue on W1.';
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return `Over ${MAX_FILE_SIZE_MB} MB. Fastify rejects this before MIME routing.`;
  }
  const name = file.name.toLowerCase();
  if (name.endsWith('.xls') && !name.endsWith('.xlsx')) {
    return 'Legacy .xls is not evaluated. Export .xlsx or .csv.';
  }
  if (/\.(xlsm|xlsb)$/i.test(name)) {
    return 'Macro/binary Excel is not an intake MIME. Export .xlsx or .csv.';
  }
  if (/\.(heic|heif)$/i.test(name) || file.type === 'image/heic' || file.type === 'image/heif') {
    return 'HEIC is not on the intake allowlist. Capture JPEG/PNG or convert first.';
  }
  if (file.type.startsWith('audio/') || /\.(ogg|opus|mp3|m4a|wav)$/i.test(name)) {
    return 'Voice notes are W10, not document ingest. They are never an approval.';
  }
  if (/\.(doc|docx|ppt|pptx|zip|rar|7z)$/i.test(name)) {
    return 'Unsupported type. Images, PDF, xlsx, and csv only. The server still decides from magic bytes.';
  }
  return null;
}

export function formatFileBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
