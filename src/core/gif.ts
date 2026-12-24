// GIF decoding with frame disposal. omggif (MIT) reads the blocks; the pictures are decoded here, so that damaged
// data is noticed. Works in Node and the browser.
import omggif from 'omggif';

export interface GifFrames {
  width: number;
  height: number;
  /** Composited RGBA frames (straight alpha already flattened onto `background`). */
  frames: Uint8Array[];
  /** Display duration of each frame in seconds, after browser style clamping. */
  delays: number[];
  /** Loop count: null means play once, 0 means loop forever, n means n extra loops. */
  loopCount: number | null;
  /** True when at least one delay of 0 or 0.01 s was raised to 0.1 s. */
  delayClamped: boolean;
  /** True when any shown pixel was transparent (and so took the background colour). */
  transparent: boolean;
  /**
   * True when the block structure stops before the GIF trailer (0x3B): the file was probably cut short, possibly
   * at a frame boundary, so frames may be missing. Bytes after the trailer are ignored, as GIF readers do.
   */
  truncated: boolean;
  /** Frames whose picture data stops before the frame is full; the pixels that are missing were left as they were. */
  damagedFrames: number;
}

/**
 * The pixels of all frames together (512 MB) that a picture may have which grows for its first frame. A few bytes can
 * ask for any size. Browsers refuse the largest ones as well.
 */
const MAX_GROWN_PIXELS = 1 << 27;

/**
 * Decodes every frame of a GIF. Transparent pixels are composited onto `background` (sRGB, default white, the
 * usual page colour). Frame delays of 0 or 1 hundredth of a second are played at 100 ms by common browsers, so they
 * are raised to 0.1 s; pass `clampDelays: false` to keep the encoded values (0 becomes 0.1 s regardless).
 */
export function decodeGif(
  bytes: Uint8Array,
  opts: { background?: [number, number, number]; clampDelays?: boolean } = {},
): GifFrames {
  const bg = opts.background ?? [255, 255, 255];
  const clamp = opts.clampDelays ?? true;
  const blocks = readBlocks(bytes);
  // omggif throws on plain text blocks. Browsers do not show them, so they are cut out first.
  const data = withoutRanges(bytes, blocks.plainText);
  const reader = new omggif.GifReader(data as unknown as ConstructorParameters<typeof omggif.GifReader>[0]);
  const n = reader.numFrames();
  // Browsers make the picture as large as its first frame needs, whatever size the file states.
  const first = n > 0 ? reader.frameInfo(0) : { x: 0, y: 0, width: 0, height: 0 };
  const width = Math.max(reader.width, first.x + first.width);
  const height = Math.max(reader.height, first.y + first.height);
  const grown = width * height > reader.width * reader.height;
  if (grown && width * height * n > MAX_GROWN_PIXELS) {
    throw new Error(`the first frame of this GIF needs ${width} x ${height} pixels, but the file states ${reader.width} x ${reader.height}. That is too much for ${n} frames`);
  }
  const canvas = new Uint8Array(width * height * 4); // transparent black
  let saved: Uint8Array | null = null;
  const frames: Uint8Array[] = [];
  const delays: number[] = [];
  let delayClamped = false;
  let transparent = false;
  let damagedFrames = 0;
  for (let i = 0; i < n; i++) {
    const info = reader.frameInfo(i);
    if (!blocks.control[i]) {
      // omggif repeats the previous image's control block here; it holds for one image only
      info.delay = info.disposal = 0;
      info.transparent_index = null;
    }
    // 4 is not in the standard; browsers treat it as 3
    const restore = info.disposal === 3 || info.disposal === 4;
    if (restore) saved = canvas.slice();
    if (!drawImage(data, info, canvas, width, height)) damagedFrames++;
    // flatten onto the background
    const out = new Uint8Array(width * height * 4);
    for (let p = 0; p < canvas.length; p += 4) {
      const a = canvas[p + 3] / 255;
      if (a < 1) transparent = true;
      out[p] = Math.round(canvas[p] * a + bg[0] * (1 - a));
      out[p + 1] = Math.round(canvas[p + 1] * a + bg[1] * (1 - a));
      out[p + 2] = Math.round(canvas[p + 2] * a + bg[2] * (1 - a));
      out[p + 3] = 255;
    }
    frames.push(out);
    let cs = info.delay;
    if (cs <= 1 && (clamp || cs === 0)) {
      if (clamp) delayClamped = true;
      cs = 10;
    }
    delays.push(cs / 100);
    if (info.disposal === 2) {
      for (let y = info.y; y < info.y + info.height && y < height; y++) {
        for (let x = info.x; x < info.x + info.width && x < width; x++) {
          const p = (y * width + x) * 4;
          canvas[p] = canvas[p + 1] = canvas[p + 2] = canvas[p + 3] = 0;
        }
      }
    } else if (restore && saved) {
      canvas.set(saved);
    }
  }
  return { width, height, frames, delays, loopCount: blocks.loopCount, delayClamped, transparent, truncated: !blocks.trailer, damagedFrames };
}

/** The warning for a GIF with damaged frames, in the command line and on the web page. */
export function damagedGifMessage(gif: GifFrames): string {
  return `The picture data of ${gif.damagedFrames} of ${gif.frames.length} frames stops early, so the file is damaged and those frames were only partly screened.`;
}

/** First row and row step of the four passes of an interlaced image. */
const PASSES = [[0, 8], [4, 8], [2, 4], [1, 2]] as const;

/**
 * Decodes one image (LZW) onto the RGBA canvas. Pixels outside the canvas and transparent ones are not drawn.
 * An index that is not in the colour table is black, as in browsers.
 * Returns false when the data ends before the image is full.
 */
function drawImage(b: Uint8Array, f: omggif.Frame, canvas: Uint8Array, width: number, height: number): boolean {
  const total = f.width * f.height;
  const palette = f.palette_offset;
  let col = 0;
  let pass = 0;
  let row = 0;
  let done = 0;
  const put = (index: number): void => {
    const x = f.x + col;
    const y = f.y + row;
    if (index !== f.transparent_index && x < width && y < height) {
      const p = (y * width + x) * 4;
      const known = palette !== null && index < f.palette_size!;
      const c = known ? palette + index * 3 : 0;
      canvas[p] = known ? b[c] : 0;
      canvas[p + 1] = known ? b[c + 1] : 0;
      canvas[p + 2] = known ? b[c + 2] : 0;
      canvas[p + 3] = 255;
    }
    done++;
    if (++col < f.width) return;
    col = 0;
    row += f.interlaced ? PASSES[pass][1] : 1;
    while (f.interlaced && row >= f.height && pass < 3) row = PASSES[++pass][0];
  };

  let p = f.data_offset;
  const minBits = b[p++];
  if (minBits > 11) return total === 0;
  const clear = 1 << minBits;
  const prefix = new Uint16Array(4096);
  const suffix = new Uint8Array(4096);
  const stack = new Uint8Array(4097);
  let next = clear + 2;
  let size = minBits + 1;
  let prev = -1;
  let first = 0;
  let bits = 0;
  let nBits = 0;
  let left = b[p++]; // bytes left in the sub-block
  while (done < total) {
    while (nBits < size) {
      if (left === 0) return false;
      bits |= b[p++] << nBits;
      nBits += 8;
      if (--left === 0) left = b[p++];
    }
    const code = bits & ((1 << size) - 1);
    bits >>>= size;
    nBits -= size;
    if (code === clear) {
      next = clear + 2;
      size = minBits + 1;
      prev = -1;
      continue;
    }
    // the end code, or a code that cannot occur here
    if (code === clear + 1 || code > next || (prev < 0 && code > clear) || (code === next && next === 4096)) return false;
    let top = 0;
    let c = code;
    if (code === next) {
      stack[top++] = first;
      c = prev;
    }
    while (c > clear) {
      stack[top++] = suffix[c];
      c = prefix[c];
    }
    first = c;
    stack[top++] = c;
    while (top > 0 && done < total) put(stack[--top]);
    if (prev >= 0 && next < 4096) {
      prefix[next] = prev;
      suffix[next++] = first;
      if (next === 1 << size && size < 12) size++;
    }
    prev = code;
  }
  return true;
}

/**
 * Timestamps for analysing a GIF while looping (Understanding 2.3.1). A looping GIF is played for at least
 * `minLoops` full loops and at least `minSeconds`, so the last to first frame wrap is included. A GIF that plays
 * once is played once.
 */
export function loopGifFrames(
  gif: GifFrames,
  minSeconds = 6,
  minLoops = 2,
): { frame: number; t: number }[] {
  const total = gif.delays.reduce((a, b) => a + b, 0);
  const loops = gif.loopCount === null || gif.frames.length < 2
    ? 1
    : gif.loopCount === 0
      ? Math.max(minLoops, Math.ceil(minSeconds / Math.max(total, 1e-3)))
      : Math.min(gif.loopCount + 1, Math.max(minLoops, Math.ceil(minSeconds / Math.max(total, 1e-3))));
  const out: { frame: number; t: number }[] = [];
  let t = 0;
  for (let l = 0; l < loops; l++) {
    for (let i = 0; i < gif.frames.length; i++) {
      out.push({ frame: i, t });
      t += gif.delays[i];
    }
  }
  // a final sample at the end of the last frame, so the last frame's display time is counted
  if (gif.frames.length > 1) out.push({ frame: gif.frames.length - 1, t: t - 1e-3 });
  return out;
}

/** What omggif does not tell, read from the block structure. */
interface GifBlocks {
  /** Whether the blocks reach the trailer. Anything after the trailer is not looked at. */
  trailer: boolean;
  /** Loop count: null when no loop marker was found, 0 for ever, n for n extra loops. */
  loopCount: number | null;
  /** Per image: whether a graphic control block (delay, transparency, disposal) belongs to it. */
  control: boolean[];
  /** Start and end (exclusive) of every plain text block. */
  plainText: [number, number][];
}

/** A copy of the bytes without the given ranges, which are in order and do not overlap. */
function withoutRanges(b: Uint8Array, ranges: [number, number][]): Uint8Array {
  if (ranges.length === 0) return b;
  const out = new Uint8Array(b.length);
  let from = 0;
  let to = 0;
  for (const [start, end] of ranges) {
    out.set(b.subarray(from, start), to);
    to += start - from;
    from = end;
  }
  out.set(b.subarray(from), to);
  return out.subarray(0, to + b.length - from);
}

/** Walks the GIF block structure (header, colour tables, extensions, images). */
function readBlocks(b: Uint8Array): GifBlocks {
  const out: GifBlocks = { trailer: false, loopCount: null, control: [], plainText: [] };
  let control = false;
  if (b.length < 13) return out;
  let p = 13;
  if (b[10] & 0x80) p += 3 * (1 << ((b[10] & 0x07) + 1));
  const subBlocks = (each?: (start: number, length: number) => void): boolean => {
    while (p < b.length) {
      const n = b[p++];
      if (n === 0) return true;
      each?.(p, n);
      p += n;
    }
    return false;
  };
  while (p < b.length) {
    const id = b[p++];
    if (id === 0x3b) {
      out.trailer = true;
      return out;
    }
    if (id === 0x21) {
      const start = p - 1;
      const label = b[p++];
      if (label === 0xf9) control = true;
      // Browsers read the loop count from both names, in any sub-block whose id is 1 (2 is a buffer size).
      let loops = false;
      const closed = subBlocks((at, n) => {
        if (label === 0xff && n === 11) loops = /^(NETSCAPE2|ANIMEXTS1)\.0$/.test(String.fromCharCode(...b.subarray(at, at + n)));
        else if (loops && n >= 3 && (b[at] & 7) === 1) out.loopCount = b[at + 1] | (b[at + 2] << 8);
      });
      if (label === 0x01) {
        // By the standard, a control block in front of it belongs to the text. Browsers use it for the next image.
        out.plainText.push([start, Math.min(p, b.length)]);
      }
      if (!closed) return out;
    } else if (id === 0x2c) {
      out.control.push(control);
      control = false;
      if (p + 9 > b.length) return out;
      const flags = b[p + 8];
      p += 9;
      if (flags & 0x80) p += 3 * (1 << ((flags & 0x07) + 1));
      p++; // LZW minimum code size
      if (!subBlocks()) return out;
    } else {
      return out;
    }
  }
  return out;
}
