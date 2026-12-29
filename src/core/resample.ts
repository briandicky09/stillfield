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
  /** Cells with exactly the colour of the preceding frame (colour input only). */
  readonly unchanged: Uint8Array | null;
  /** Rows of cells made of exactly the bytes of the preceding frame (colour input only). */
  readonly unchangedRows: Uint8Array | null;
  private havePrevious = false;
  /** The preceding frame, to find what did not change. Null when that frame could not be read as whole words. */
  private previous: Uint32Array | null = null;
  /** Source rows that changed since the preceding frame. */
  private changedSource: Uint8Array;
  /** Whole 2 x 2 pixel cells. */
  private readonly pairs: boolean;
  /** For each row of cells: its first source row and the row after its last. */
  private readonly firstSource: Int32Array;
  private readonly endSource: Int32Array;
  private accR: Float32Array;
  private accG: Float32Array;
  private accB: Float32Array;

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
    const colour = format !== 'luminance';
    this.unchanged = colour ? new Uint8Array(n) : null;
    this.unchangedRows = colour ? new Uint8Array(gridH) : null;
    this.pairs = colour && srcW === 2 * gridW && srcH === 2 * gridH;
    this.changedSource = new Uint8Array(srcH);
    this.firstSource = new Int32Array(gridH).fill(srcH);
    this.endSource = new Int32Array(gridH);
    for (let sy = 0; sy < srcH; sy++) {
      for (let k = this.ay.start[sy]; k < this.ay.start[sy] + this.ay.count[sy]; k++) {
        const y = this.ay.targets[k];
        this.firstSource[y] = Math.min(this.firstSource[y], sy);
        this.endSource[y] = sy + 1;
      }
    }
    this.accR = new Float32Array(gridW);
    this.accG = new Float32Array(gridW);
    this.accB = new Float32Array(gridW);
  }

  /**
   * Marks the rows of cells whose source bytes are those of the preceding frame. Returns the bytes of this frame as
   * whole words, or null when they cannot be read so. That only costs time: then every row counts as changed.
   */
  private compareRows(data: ArrayLike<number>, stride: number, unchangedRows: Uint8Array): Uint32Array | null {
    const { srcW, srcH, gridH, changedSource, firstSource, endSource } = this;
    unchangedRows.fill(0);
    const row = (srcW * stride) / 4;
    const words = row * srcH;
    if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray) || data.byteOffset % 4 || !Number.isInteger(words)) {
      return null;
    }
    const now = new Uint32Array(data.buffer, data.byteOffset, words);
    const before = this.previous;
    if (before && this.havePrevious) {
      for (let sy = 0; sy < srcH; sy++) {
        // a row can start inside a word; the shared word then counts for both rows
        const end = Math.ceil((sy + 1) * row);
        let i = Math.floor(sy * row);
        while (i + 4 <= end && !((now[i] ^ before[i]) | (now[i + 1] ^ before[i + 1]) | (now[i + 2] ^ before[i + 2]) | (now[i + 3] ^ before[i + 3]))) i += 4;
        while (i < end && now[i] === before[i]) i++;
        changedSource[sy] = i < end ? 1 : 0;
      }
      for (let y = 0; y < gridH; y++) {
        let same = 1;
        for (let sy = firstSource[y]; sy < endSource[y]; sy++) if (changedSource[sy]) same = 0;
        unchangedRows[y] = same;
      }
    }
    return now;
  }

  // A decoded video normally has exactly two pixels on each axis per cell.
  // Each pixel belongs to just one cell, with no fractional edges to look up.
  private runPairs(data: ArrayLike<number>, now: Uint32Array | null, stride: number, unchanged: Uint8Array, unchangedRows: Uint8Array): void {
    const { srcW, gridW, gridH, R, G, B, L, havePrevious } = this;
    // Four cells are 8 pixels in two rows: 6 or 8 whole words each when the rows start at one.
    const before = havePrevious && now && (srcW * stride) % 4 === 0 ? this.previous : null;
    const rowWords = (srcW * stride) / 4;
    const fourWords = 2 * stride;
    const lut = SRGB_TO_LINEAR;
    const fround = Math.fround;
    const row = srcW * stride;
    this.havePrevious = false;
    for (let y = 0, i = 0; y < gridH; y++) {
      if (unchangedRows[y]) {
        unchanged.fill(1, i, i + gridW);
        i += gridW;
        continue;
      }
      let p = 2 * y * row;
      for (let x = 0; x < gridW; x++, i++, p += 2 * stride) {
        if (before && now) {
          while (x % 4 === 0 && x + 4 <= gridW) {
            let a = p / 4;
            const end = a + fourWords;
            while (a < end && now[a] === before[a] && now[a + rowWords] === before[a + rowWords]) a++;
            if (a < end) break;
            unchanged[i] = unchanged[i + 1] = unchanged[i + 2] = unchanged[i + 3] = 1;
            x += 4;
            i += 4;
            p += 8 * stride;
          }
          if (x >= gridW) break;
        }
        // Half of any entry in the linear table is exactly representable in Float32.
        // Round each row average before averaging the two rows, just as the box filter does.
        const q = p + row;
        const r = fround((fround((lut[data[p]] + lut[data[p + stride]]) * 0.5) + fround((lut[data[q]] + lut[data[q + stride]]) * 0.5)) * 0.5);
        const g = fround((fround((lut[data[p + 1]] + lut[data[p + stride + 1]]) * 0.5) + fround((lut[data[q + 1]] + lut[data[q + stride + 1]]) * 0.5)) * 0.5);
        const b = fround((fround((lut[data[p + 2]] + lut[data[p + stride + 2]]) * 0.5) + fround((lut[data[q + 2]] + lut[data[q + stride + 2]]) * 0.5)) * 0.5);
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

  /** Cells with fractional edges: a GIF with an odd size, or a picture that is not two pixels to a cell. */
  private runBoxes(data: ArrayLike<number>, stride: number, unchanged: Uint8Array, unchangedRows: Uint8Array): void {
    const { srcW, gridW, gridH, ax, ay, rowR, rowG, rowB, accR, accG, accB, R, G, B, L, firstSource, endSource, havePrevious } = this;
    const lut = SRGB_TO_LINEAR;
    this.havePrevious = false;
    let averaged = -1; // the source row that rowR, rowG and rowB hold; two rows of cells can share one
    for (let y = 0; y < gridH; y++) {
      const base = y * gridW;
      if (unchangedRows[y]) {
        unchanged.fill(1, base, base + gridW);
        continue;
      }
      accR.fill(0);
      accG.fill(0);
      accB.fill(0);
      for (let sy = firstSource[y]; sy < endSource[y]; sy++) {
        if (sy !== averaged) {
          averaged = sy;
          rowR.fill(0);
          rowG.fill(0);
          rowB.fill(0);
          for (let sx = 0, p = sy * srcW * stride; sx < srcW; sx++, p += stride) {
            const s0 = ax.start[sx];
            const s1 = s0 + ax.count[sx];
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
        let k = ay.start[sy];
        while (ay.targets[k] !== y) k++;
        const w = ay.weights[k];
        for (let x = 0; x < gridW; x++) {
          accR[x] += rowR[x] * w;
          accG[x] += rowG[x] * w;
          accB[x] += rowB[x] * w;
        }
      }
      for (let x = 0, i = base; x < gridW; x++, i++) {
        const r = accR[x];
        const g = accG[x];
        const b = accB[x];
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
    const { srcW, srcH, gridW, ax, ay, rowR, L, unchanged, unchangedRows } = this;
    const stride = this.format === 'rgba' ? 4 : this.format === 'rgb' ? 3 : 1;
    if (data.length < srcW * srcH * stride) {
      throw new Error(`frame has ${data.length} values, expected ${srcW * srcH * stride}`);
    }
    if (unchanged && unchangedRows) {
      const now = this.compareRows(data, stride, unchangedRows);
      if (this.pairs) this.runPairs(data, now, stride, unchanged, unchangedRows);
      else this.runBoxes(data, stride, unchanged, unchangedRows);
      if (!now) this.previous = null;
      else if (this.previous) this.previous.set(now);
      else this.previous = now.slice();
      return;
    }
    L.fill(0);
    for (let sy = 0, p = 0; sy < srcH; sy++) {
      rowR.fill(0);
      for (let sx = 0; sx < srcW; sx++, p++) {
        const s0 = ax.start[sx];
        const s1 = s0 + ax.count[sx];
        const v = data[p];
        for (let k = s0; k < s1; k++) rowR[ax.targets[k]] += v * ax.weights[k];
      }
      const y0 = ay.start[sy];
      const y1 = y0 + ay.count[sy];
      for (let k = y0; k < y1; k++) {
        const base = ay.targets[k] * gridW;
        const w = ay.weights[k];
        for (let x = 0; x < gridW; x++) L[base + x] += rowR[x] * w;
      }
    }
  }
}
