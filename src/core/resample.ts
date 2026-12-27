// Area averaging resampler from frame pixels to the analysis grid, in linear light.
import { SRGB_TO_LINEAR } from './color.ts';
import type { PixelFormat } from './types.ts';

interface Axis {
  /** For each source index: start offset into `targets`/`weights`. */
  start: Int32Array;
  count: Int32Array;
  targets: Int32Array;
  weights: Float32Array;
}

/** Builds source to target contributions for one axis (box filter, exact fractional coverage). */
function buildAxis(src: number, dst: number): Axis {
  const per: { t: number; w: number }[][] = Array.from({ length: src }, () => []);
  const scale = src / dst;
  for (let t = 0; t < dst; t++) {
    const a = t * scale;
    const b = (t + 1) * scale;
    for (let s = Math.floor(a); s < Math.ceil(b) && s < src; s++) {
      const w = Math.min(b, s + 1) - Math.max(a, s);
      if (w > 1e-9) per[s].push({ t, w: w / scale });
    }
  }
  const start = new Int32Array(src);
  const count = new Int32Array(src);
  let n = 0;
  for (let s = 0; s < src; s++) {
    start[s] = n;
    count[s] = per[s].length;
    n += per[s].length;
  }
  const targets = new Int32Array(n);
  const weights = new Float32Array(n);
  for (let s = 0, k = 0; s < src; s++) for (const c of per[s]) {
    targets[k] = c.t;
    weights[k++] = c.w;
  }
  return { start, count, targets, weights };
}

// Half of any entry in the linear table is exactly representable in Float32.
// Round each row average before averaging the two rows, just as the box filter does.
function average4(data: ArrayLike<number>, top: number, bottom: number, stride: number): number {
  const lut = SRGB_TO_LINEAR;
  const a = Math.fround((lut[data[top]] + lut[data[top + stride]]) * 0.5);
  const b = Math.fround((lut[data[bottom]] + lut[data[bottom + stride]]) * 0.5);
  return Math.fround((a + b) * 0.5);
}

export class GridResampler {
  readonly srcW: number;
  readonly srcH: number;
  readonly gridW: number;
  readonly gridH: number;
  readonly format: PixelFormat;
  private ax: Axis;
  private ay: Axis;
  private rowR: Float32Array;
  private rowG: Float32Array;
  private rowB: Float32Array;
  /** Output, linear light per cell. For `luminance` input only `L` is filled. */
  readonly R: Float32Array;
  readonly G: Float32Array;
  readonly B: Float32Array;
  readonly L: Float32Array;
  /** Exact matches to the preceding frame, only for whole 2 x 2 colour cells. */
  readonly unchanged: Uint8Array | null;
  private havePrevious = false;

  constructor(srcW: number, srcH: number, gridW: number, gridH: number, format: PixelFormat) {
    this.srcW = srcW;
    this.srcH = srcH;
    this.gridW = gridW;
    this.gridH = gridH;
    this.format = format;
    this.ax = buildAxis(srcW, gridW);
    this.ay = buildAxis(srcH, gridH);
    this.rowR = new Float32Array(gridW);
    this.rowG = new Float32Array(gridW);
    this.rowB = new Float32Array(gridW);
    const n = gridW * gridH;
    this.R = new Float32Array(n);
    this.G = new Float32Array(n);
    this.B = new Float32Array(n);
    this.L = new Float32Array(n);
    this.unchanged = format !== 'luminance' && srcW === 2 * gridW && srcH === 2 * gridH ? new Uint8Array(n) : null;
  }

  // A decoded video normally has exactly two pixels on each axis per cell.
  // Each pixel belongs to just one cell, with no fractional edges to look up.
  private runPairs(data: ArrayLike<number>, stride: number, unchanged: Uint8Array): void {
    const { srcW, gridW, gridH, R, G, B, L, havePrevious } = this;
    const row = srcW * stride;
    this.havePrevious = false;
    for (let y = 0, i = 0; y < gridH; y++) {
      let p = 2 * y * row;
      for (let x = 0; x < gridW; x++, i++, p += 2 * stride) {
        const r = average4(data, p, p + row, stride);
        const g = average4(data, p + 1, p + row + 1, stride);
        const b = average4(data, p + 2, p + row + 2, stride);
        if (havePrevious && r === R[i] && g === G[i] && b === B[i]) {
          unchanged[i] = 1;
          continue;
        }
        unchanged[i] = 0;
        R[i] = r;
        G[i] = g;
        B[i] = b;
        L[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
    }
    this.havePrevious = true;
  }

  /** Resamples one frame. `data` is Uint8 RGBA/RGB (sRGB) or Float32 linear luminance. */
  run(data: ArrayLike<number>): void {
    const { srcW, srcH, gridW, ax, ay, rowR, rowG, rowB, R, G, B, L } = this;
    const lut = SRGB_TO_LINEAR;
    const lumOnly = this.format === 'luminance';
    const stride = this.format === 'rgba' ? 4 : this.format === 'rgb' ? 3 : 1;
    if (data.length < srcW * srcH * stride) {
      throw new Error(`frame has ${data.length} values, expected ${srcW * srcH * stride}`);
    }
    if (this.unchanged) return this.runPairs(data, stride, this.unchanged);
    R.fill(0);
    G.fill(0);
    B.fill(0);
    L.fill(0);
    for (let sy = 0; sy < srcH; sy++) {
      rowR.fill(0);
      if (!lumOnly) {
        rowG.fill(0);
        rowB.fill(0);
      }
      let p = sy * srcW * stride;
      for (let sx = 0; sx < srcW; sx++, p += stride) {
        const s0 = ax.start[sx];
        const s1 = s0 + ax.count[sx];
        if (lumOnly) {
          const v = data[p];
          for (let k = s0; k < s1; k++) rowR[ax.targets[k]] += v * ax.weights[k];
        } else {
          const r = lut[data[p]];
          const g = lut[data[p + 1]];
          const b = lut[data[p + 2]];
          for (let k = s0; k < s1; k++) {
            const t = ax.targets[k];
            const w = ax.weights[k];
            rowR[t] += r * w;
            rowG[t] += g * w;
            rowB[t] += b * w;
          }
        }
      }
      const y0 = ay.start[sy];
      const y1 = y0 + ay.count[sy];
      for (let k = y0; k < y1; k++) {
        const base = ay.targets[k] * gridW;
        const w = ay.weights[k];
        if (lumOnly) {
          for (let x = 0; x < gridW; x++) L[base + x] += rowR[x] * w;
        } else {
          for (let x = 0; x < gridW; x++) {
            R[base + x] += rowR[x] * w;
            G[base + x] += rowG[x] * w;
            B[base + x] += rowB[x] * w;
          }
        }
      }
    }
    if (!lumOnly) {
      for (let i = 0; i < L.length; i++) L[i] = 0.2126 * R[i] + 0.7152 * G[i] + 0.0722 * B[i];
    }
  }
}
