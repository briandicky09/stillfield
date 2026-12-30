// Parses and applies the command line crop: a centred aspect, or an exact rectangle in the shown picture.
import type { CropInfo } from '../core/types.ts';

export type CropSpec =
  | { kind: 'aspect'; width: number; height: number; option: string }
  | { kind: 'rect'; x: number; y: number; width: number; height: number; option: string };

/** Reads `--crop`: either `W:H` for a centred crop of that shape, or `WxH+X+Y` in shown picture pixels. */
export function parseCrop(value: string): CropSpec {
  const aspect = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(value.trim());
  if (aspect) {
    const [, w, h] = aspect.map(Number);
    if (w > 0 && h > 0) return { kind: 'aspect', width: w, height: h, option: value };
  }
  const rect = /^(\d+)x(\d+)\+(\d+)\+(\d+)$/i.exec(value.trim());
  if (rect) {
    const [, width, height, x, y] = rect.map(Number);
    if (width > 0 && height > 0) return { kind: 'rect', x, y, width, height, option: value };
  }
  throw new Error(`--crop must be an aspect like 9:16 or a rectangle like 608x1080+656+0 (got "${value}")`);
}

/** ffmpeg's centred crop rounds a half pixel to the nearest even pixel (lrint). */
function centred(free: number): number {
  const down = Math.floor(free / 2);
  return free % 2 === 0 || down % 2 === 0 ? down : down + 1;
}

/** Resolves a crop against the size of the shown picture (after rotation and non square pixel correction). */
export function resolveCrop(spec: CropSpec, frameWidth: number, frameHeight: number): CropInfo {
  let x: number;
  let y: number;
  let width: number;
  let height: number;
  if (spec.kind === 'rect') {
    ({ x, y, width, height } = spec);
  } else {
    const shape = spec.width / spec.height;
    if (frameWidth / frameHeight > shape) {
      height = frameHeight;
      width = Math.max(1, Math.round(frameHeight * shape));
    } else {
      width = frameWidth;
      height = Math.max(1, Math.round(frameWidth / shape));
    }
    width = Math.min(width, frameWidth);
    height = Math.min(height, frameHeight);
    x = centred(frameWidth - width);
    y = centred(frameHeight - height);
  }
  if (x < 0 || y < 0 || x + width > frameWidth || y + height > frameHeight) {
    throw new Error(
      `--crop ${spec.option} is outside the shown picture (${frameWidth} x ${frameHeight}); ` +
        'use WIDTHxHEIGHT+X+Y inside it',
    );
  }
  return { option: spec.option, x, y, width, height, frameWidth, frameHeight };
}

/** The sentence every cropped report carries, so a pass can never read as one of the whole picture. */
export function cropNote(crop: CropInfo): string {
  return (
    `Only the ${crop.width} x ${crop.height} rectangle at ${crop.x},${crop.y} of the ${crop.frameWidth} x ${crop.frameHeight} ` +
    `shown picture was screened (crop ${crop.option}). It was measured as the whole picture; a pass says nothing about the rest.`
  );
}

/** Copies one rectangle out of an RGB or RGBA frame. */
export function cropPixels(data: Uint8Array, sourceWidth: number, crop: CropInfo, channels: 3 | 4): Uint8Array {
  const row = crop.width * channels;
  const out = new Uint8Array(row * crop.height);
  for (let y = 0; y < crop.height; y++) {
    const from = ((crop.y + y) * sourceWidth + crop.x) * channels;
    out.set(data.subarray(from, from + row), y * row);
  }
  return out;
}
