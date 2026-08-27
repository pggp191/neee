import { fileTypeFromBuffer } from 'file-type';
import { classifyWaMediaMime, type WaMediaLane } from '@gwen/shared';

export type DetectedWaMedia = {
  mime: string;
  lane: WaMediaLane;
  ext: string;
};

/** Route WhatsApp bytes on magic, never on the declared MIME or file name. */
export async function detectWaMedia(bytes: Uint8Array): Promise<DetectedWaMedia> {
  try {
    const detected = await fileTypeFromBuffer(bytes);
    const mime = detected?.mime ?? 'application/octet-stream';
    return {
      mime,
      lane: classifyWaMediaMime(mime),
      ext: detected?.ext ? `.${detected.ext}` : '',
    };
  } catch {
    return { mime: 'application/octet-stream', lane: 'rejected', ext: '' };
  }
}
