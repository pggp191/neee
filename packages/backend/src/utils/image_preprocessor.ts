import sharp from 'sharp';
import { env } from '../config/env.js';

export interface NormalisedImage {
  buffer: Buffer;
  width: number;
  height: number;
  edgePx: number;
}

export class ImagePreprocessor {
  /**
   * Normalises a camera photo for Stark. Returns a BUFFER: the original file on
   * disk is never modified or replaced.
   */
  public static async normaliseForOcr(
    inputBuffer: Buffer,
    maxEdgePx: number = env.STARK_IMAGE_MAX_EDGE_PX,
  ): Promise<NormalisedImage> {
    const pipeline = sharp(inputBuffer, {
      limitInputPixels: 268402689,
      failOn: 'error',
    })
      .rotate()
      .resize(maxEdgePx, maxEdgePx, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85, mozjpeg: true });

    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    return { buffer: data, width: info.width, height: info.height, edgePx: maxEdgePx };
  }

  /**
   * Crop a field box from the ORIGINAL upload. Returns a JPEG buffer.
   * Never writes over the source file.
   */
  public static async cropRegion(
    inputBuffer: Buffer,
    region: { left: number; top: number; width: number; height: number },
  ): Promise<Buffer> {
    return sharp(inputBuffer, { limitInputPixels: 268402689, failOn: 'error' })
      .extract(region)
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer();
  }
}

export function boxToExtractRegion(
  box: { x: number; y: number; width: number; height: number; unit?: string },
  imageWidth: number,
  imageHeight: number,
): { left: number; top: number; width: number; height: number } | null {
  if (imageWidth < 1 || imageHeight < 1) return null;
  let x = box.x;
  let y = box.y;
  let w = box.width;
  let h = box.height;
  if (box.unit === 'ratio') {
    x *= imageWidth;
    y *= imageHeight;
    w *= imageWidth;
    h *= imageHeight;
  } else if (box.unit !== 'px') {
    x = (box.x / 1000) * imageWidth;
    y = (box.y / 1000) * imageHeight;
    w = (box.width / 1000) * imageWidth;
    h = (box.height / 1000) * imageHeight;
  }
  const left = Math.max(0, Math.floor(x));
  const top = Math.max(0, Math.floor(y));
  const width = Math.min(imageWidth - left, Math.floor(w));
  const height = Math.min(imageHeight - top, Math.floor(h));
  if (width < 2 || height < 2) return null;
  return { left, top, width, height };
}

export async function cropExemplarRegion(
  inputBuffer: Buffer,
  box: { x: number; y: number; width: number; height: number; unit?: string },
): Promise<Buffer | null> {
  const meta = await sharp(inputBuffer, { limitInputPixels: 268402689, failOn: 'error' }).metadata();
  const imageWidth = meta.width ?? 0;
  const imageHeight = meta.height ?? 0;
  const region = boxToExtractRegion(box, imageWidth, imageHeight);
  if (!region) return null;
  try {
    return await ImagePreprocessor.cropRegion(inputBuffer, region);
  } catch {
    return null;
  }
}
