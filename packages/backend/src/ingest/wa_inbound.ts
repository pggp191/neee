import { fileTypeFromBuffer } from 'file-type';
import { classifyWaMediaMime, type WaMediaLane } from '@gwen/shared';

export type DetectedWaMedia = {
  mime: string;
  lane: WaMediaLane;
  ext: string;
};

function startsWith(bytes: Uint8Array, magic: number[]): boolean {
  if (bytes.length < magic.length) return false;
  return magic.every((byte, index) => bytes[index] === byte);
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/** Plain CSV: printable text with commas. Never treat ELF/EXE as a sheet. */
export function looksLikeWaCsv(bytes: Uint8Array): boolean {
  if (bytes.length < 8 || bytes.includes(0)) return false;
  const sample = Buffer.from(bytes.subarray(0, 4096)).toString('utf8');
  if (!/^[\u0009\u000A\u000D\u0020-\u007E]+$/.test(sample)) return false;
  const lines = sample.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length < 2) return false;
  return lines.slice(0, 5).filter((line) => line.includes(',')).length >= 2;
}

/**
 * WhatsApp intake magic. Inspect bytes, never Baileys Content-Type or a file name.
 * PK/zip is left to `file-type` so a generic zip is rejected and .xlsx is a spreadsheet.
 */
export function sniffWaMagic(bytes: Uint8Array): DetectedWaMedia | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { mime: 'image/jpeg', lane: 'image', ext: '.jpg' };
  }
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) {
    return { mime: 'image/png', lane: 'image', ext: '.png' };
  }
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) {
    return { mime: 'image/gif', lane: 'image', ext: '.gif' };
  }
  if (asciiAt(bytes, 0, '%PDF')) {
    return { mime: 'application/pdf', lane: 'pdf', ext: '.pdf' };
  }
  if (asciiAt(bytes, 0, 'OggS')) {
    return { mime: 'audio/ogg', lane: 'audio', ext: '.ogg' };
  }
  if (asciiAt(bytes, 0, 'ID3')) {
    return { mime: 'audio/mpeg', lane: 'audio', ext: '.mp3' };
  }
  if (asciiAt(bytes, 0, 'RIFF') && bytes.length >= 12) {
    if (asciiAt(bytes, 8, 'WAVE')) return { mime: 'audio/wav', lane: 'audio', ext: '.wav' };
    if (asciiAt(bytes, 8, 'WEBP')) return { mime: 'image/webp', lane: 'image', ext: '.webp' };
  }
  if (looksLikeWaCsv(bytes)) {
    return { mime: 'text/csv', lane: 'spreadsheet', ext: '.csv' };
  }
  return null;
}

/** Route WhatsApp bytes on magic, never on the declared MIME or file name. */
export async function detectWaMedia(bytes: Uint8Array): Promise<DetectedWaMedia> {
  const sniffed = sniffWaMagic(bytes);
  const isZip = startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
  if (sniffed && !isZip) return sniffed;

  try {
    const detected = await fileTypeFromBuffer(bytes);
    const mime = detected?.mime ?? 'application/octet-stream';
    return {
      mime,
      lane: classifyWaMediaMime(mime),
      ext: detected?.ext ? `.${detected.ext}` : '',
    };
  } catch {
    return sniffed ?? { mime: 'application/octet-stream', lane: 'rejected', ext: '' };
  }
}
