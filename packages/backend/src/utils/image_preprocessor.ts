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
}
