// Sample locations in decode order. Timing and seeking use the same container readers.
export const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
export const u64 = (b: Uint8Array, o: number) => u32(b, o) * 2 ** 32 + u32(b, o + 4);
export const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
export const fourcc = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

export interface Box {
  type: string;
  start: number; // payload start
  end: number;
}

export function boxes(b: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  let p = from;
  while (p + 8 <= to) {
    let size = u32(b, p);
    const type = fourcc(b, p + 4);
    let head = 8;
    if (size === 1) {
      if (p + 16 > to) break;
      size = u64(b, p + 8);
      head = 16;
    } else if (size === 0) size = to - p;
    if (size < head || p + size > to) break;
    out.push({ type, start: p + head, end: p + size });
    p += size;
  }
  return out;
}

export const child = (b: Uint8Array, box: Box, type: string) => boxes(b, box.start, box.end).find((x) => x.type === type);

/**
 * Like boxes(), but null when the children do not fill the parent exactly: a child that runs past
 * the parent's end, or leftover bytes that are too small for a box header. Fragment boxes are read
 * strictly, because a damaged moof or traf read in part would count as complete.
 */
export function boxesStrict(b: Uint8Array, from: number, to: number): Box[] | null {
  const out: Box[] = [];
  let p = from;
  while (p < to) {
    if (p + 8 > to) return null;
    let size = u32(b, p);
    const type = fourcc(b, p + 4);
    let head = 8;
    if (size === 1) {
      if (p + 16 > to) return null;
      size = u64(b, p + 8);
      head = 16;
    } else if (size === 0) size = to - p;
    if (size < head || p + size > to) return null;
    out.push({ type, start: p + head, end: p + size });
    p += size;
  }
  return out;
}

export function vint(b: Uint8Array, p: number, keepMarker: boolean): { value: number; len: number; unknown: boolean } | null {
  const first = b[p];
  if (first === undefined || first === 0) return null;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || p + len > b.length) return null;
  let value = keepMarker ? first : first & (0xff >> len);
  let allOnes = (first & (0xff >> len)) === 0xff >> len;
  for (let i = 1; i < len; i++) {
    value = value * 256 + b[p + i];
    if (b[p + i] !== 0xff) allOnes = false;
  }
  return { value, len, unknown: !keepMarker && allOnes };
}

export interface Sample {
  offset: number;
  size: number;
  key: boolean;
  /** Presentation time in track ticks, before applying the edit list. */
  pts: number;
}

export interface Samples {
  config: VideoDecoderConfig;
  /** Clockwise quarter turns. */
  turns: number;
  list: Sample[];
}

const hex = (n: number) => n.toString(16).padStart(2, '0');
const decimal = (n: number) => String(n).padStart(2, '0');

/** RFC 6381 strings from the codec configuration records. AVC and HEVC also need their parameter sets. */
function config(type: string, data: Uint8Array<ArrayBuffer>): VideoDecoderConfig | undefined {
  if ((type === 'avc1' || type === 'avc3') && data.length >= 7 && data[0] === 1) {
    return { codec: `${type}.${hex(data[1])}${hex(data[2])}${hex(data[3])}`, description: data };
  }
  if ((type === 'hvc1' || type === 'hev1') && data.length >= 23 && data[0] === 1) {
    const profile = ['', 'A', 'B', 'C'][data[1] >> 6] + (data[1] & 31);
    let compatibility = 0;
    const bits = u32(data, 2);
    for (let i = 0; i < 32; i++) compatibility = compatibility * 2 + ((bits >>> i) & 1);
    const tier = data[1] & 32 ? 'H' : 'L';
    const constraints = Array.from(data.slice(6, 12), hex);
    while (constraints.at(-1) === '00') constraints.pop();
    return { codec: [type, profile, compatibility.toString(16), tier + data[12], ...constraints].join('.'), description: data };
  }
  if (type === 'vp09' && data.length >= 12 && data[0] === 1) {
    return { codec: `vp09.${decimal(data[4])}.${decimal(data[5])}.${decimal(data[6] >> 4)}` };
  }
  if (type === 'av01' && data.length >= 4 && data[0] === 0x81) {
    const tier = data[2] & 128 ? 'H' : 'M';
    const depth = data[2] & 32 ? 12 : data[2] & 64 ? 10 : 8;
    return { codec: `av01.${data[1] >> 5}.${decimal(data[1] & 31)}${tier}.${decimal(depth)}` };
  }
}

/** Only ordinary rotations. Leave a reflection, skew or other transform to the video element. */
function rotation(b: Uint8Array, trak: Box): number | undefined {
  const head = child(b, trak, 'tkhd');
  if (!head) return;
  const p = head.start + (b[head.start] === 1 ? 52 : 40);
  if (p + 36 > head.end || u32(b, p + 8) || u32(b, p + 20) || u32(b, p + 32) !== 0x40000000) return;
  const [a, sin, c, d] = [0, 4, 12, 16].map((off) => (u32(b, p + off) | 0) / 65536);
  if (a !== d || sin !== -c) return;
  if (a === 0 && Math.abs(sin) === 1) return sin === 1 ? 1 : 3;
  if (c === 0 && Math.abs(a) === 1) return a === 1 ? 0 : 2;
}

export function mp4Samples(b: Uint8Array, trak: Box, table: Box, pts: Float64Array): Samples | undefined {
  // For multiple video tracks the element may select a different one.
  const tracks = boxes(b, 0, b.length).filter((t) => t.type === 'trak');
  const videos = tracks.filter((t) => {
    const media = child(b, t, 'mdia');
    const handler = media && child(b, media, 'hdlr');
    return handler && fourcc(b, handler.start + 8) === 'vide';
  });
  if (videos.length !== 1) return;
  // Seeking tolerates some broken tables. Direct decoding needs one unambiguous time per sample.
  for (const name of ['stts', 'ctts']) {
    const times = child(b, table, name);
    if (!times) {
      if (name === 'stts' && pts.length) return;
      continue;
    }
    const n = u32(b, times.start + 4);
    if (b[times.start] > (name === 'ctts' ? 1 : 0) || times.start + 8 + 8 * n !== times.end) return;
    let total = 0;
    for (let p = times.start + 8; p < times.end; p += 8) total += u32(b, p);
    if (total !== pts.length) return;
  }
  const turns = rotation(b, trak);
  const stsd = child(b, table, 'stsd');
  if (turns === undefined || !stsd || u32(b, stsd.start + 4) !== 1 || child(b, table, 'senc') || child(b, table, 'saiz')) return;
  const entries = boxesStrict(b, stsd.start + 8, stsd.end);
  if (entries?.length !== 1) return;
  const entry = entries[0];
  const media = child(b, trak, 'mdia');
  const minf = media && child(b, media, 'minf');
  const dinf = minf && child(b, minf, 'dinf');
  const dref = dinf && child(b, dinf, 'dref');
  if (dref) {
    const ref = boxes(b, dref.start + 8, dref.end)[u16(b, entry.start + 6) - 1];
    if (!ref || ref.start + 4 > ref.end || !(u32(b, ref.start) & 1)) return;
  }
  const parts = boxesStrict(b, entry.start + 78, entry.end);
  if (!parts || parts.some((p) => p.type === 'sinf' || p.type === 'clap')) return;
  const types: Record<string, string> = { avc1: 'avcC', avc3: 'avcC', hvc1: 'hvcC', hev1: 'hvcC', vp09: 'vpcC', av01: 'av1C' };
  const record = parts.find((p) => p.type === types[entry.type]);
  if (!record || record.end - record.start > 1 << 20) return;
  const codec = config(entry.type, b.slice(record.start, record.end));
  if (!codec) return;
  codec.codedWidth = u16(b, entry.start + 24);
  codec.codedHeight = u16(b, entry.start + 26);
  const list: Sample[] = [];
  const result = { config: codec, turns, list };
  const sizes = child(b, table, 'stsz');
  if (!sizes || sizes.start + 12 > sizes.end || u32(b, sizes.start + 8) !== pts.length) return;
  if (!pts.length) return result; // empty initial table of a fragmented file
  const chunks = child(b, table, 'stco') ?? child(b, table, 'co64');
  const runs = child(b, table, 'stsc');
  const sync = child(b, table, 'stss');
  if (!chunks || !runs) return;
  const stride = chunks.type === 'co64' ? 8 : 4;
  const count = u32(b, chunks.start + 4);
  const uniform = u32(b, sizes.start + 4);
  const n = u32(b, runs.start + 4);
  const keys = sync ? u32(b, sync.start + 4) : 0;
  let run = runs.start + 8;
  if (!n || run + 12 * n !== runs.end || u32(b, run) !== 1 || chunks.start + 8 + count * stride !== chunks.end
    || (!uniform && sizes.start + 12 + pts.length * 4 !== sizes.end) || (sync && sync.start + 8 + keys * 4 !== sync.end)) return;
  let keyIndex = 0;
  for (let i = 1; i <= count; i++) {
    if (run + 12 < runs.end && u32(b, run + 12) === i) run += 12;
    const perChunk = u32(b, run + 4);
    if (!perChunk || perChunk + list.length > pts.length || u32(b, run + 8) !== 1) return;
    let offset = (stride === 8 ? u64 : u32)(b, chunks.start + 8 + (i - 1) * stride);
    for (let j = 0; j < perChunk; j++) {
      const index = list.length;
      const size = uniform || u32(b, sizes.start + 12 + index * 4);
      const key = !sync || (keyIndex < keys && u32(b, sync.start + 8 + keyIndex * 4) === index + 1);
      if (key && sync) keyIndex++;
      list.push({ offset, size, key, pts: pts[index] });
      offset += size;
    }
  }
  if (list.length === pts.length && run + 12 === runs.end && keyIndex === keys) return result;
}

/** WebM VP9 CodecPrivate is a list of feature, length and value triples. */
function vp9(data: Uint8Array, first: Uint8Array): VideoDecoderConfig | undefined {
  // CodecPrivate is optional. In the uncompressed key frame header the low profile bit
  // comes first. Profile 3 inserts a reserved zero bit before show_existing_frame.
  if (first.length < 5 || first[0] >> 6 !== 2) return;
  const profile = ((first[0] >> 5) & 1) | ((first[0] >> 3) & 2);
  const shift = profile === 3 ? 1 : 0;
  if (first[0] & (shift ? 0x0e : 0x0c)) return; // reserved, show_existing_frame or inter frame
  const sync = u32(first, 1) >>> (8 - shift);
  if ((sync & 0xffffff) !== 0x498342) return;
  const depth = profile < 2 ? 8 : (first[4] & (0x80 >> shift)) ? 12 : 10;
  let level = 10;
  for (let p = 0; p < data.length;) {
    const id = data[p++], length = data[p++];
    if (length !== 1 || p >= data.length) return;
    const value = data[p++];
    if (id === 1 && profile !== value) return;
    if (id === 2) level = value;
    if (id === 3 && depth !== value) return;
  }
  return { codec: `vp09.${decimal(profile)}.${decimal(level)}.${decimal(depth)}` };
}

/** A WebM track with no separate alpha plane, picture transform or content encoding. */
export function webmSamples(b: Uint8Array, list: Sample[], first: Uint8Array): Samples | undefined {
  let codec = '', width = 0, height = 0;
  let extra = new Uint8Array();
  const read = (start: number, end: number, video: boolean): boolean => {
    for (let p = start; p < end;) {
      const id = vint(b, p, true);
      const size = id && vint(b, p + id.len, false);
      if (!id || !size || size.unknown) return false;
      const data = p + id.len + size.len;
      p = data + size.value;
      if (p > end) return false;
      if (video) {
        // AlphaMode, PixelCrop*, Projection and StereoMode.
        if ([0x53c0, 0x54aa, 0x54bb, 0x54cc, 0x54dd, 0x7670, 0x53b8].includes(id.value)) return false;
        if (id.value === 0xb0 || id.value === 0xba) {
          let n = 0;
          for (let i = data; i < p; i++) n = 256 * n + b[i];
          if (id.value === 0xb0) width = n;
          else height = n;
        }
      } else if (id.value === 0xe0) {
        if (!read(data, p, true)) return false;
      } else if (id.value === 0x86) codec = new TextDecoder().decode(b.subarray(data, p));
      else if (id.value === 0x63a2) extra = b.slice(data, p);
      else if (id.value === 0x6d80 || id.value === 0x23314f || id.value === 0x56aa) return false;
    }
    return true;
  };
  if (!read(0, b.length, false) || !width || !height) return;
  const decoder = codec === 'V_VP8' ? { codec: 'vp8' } : codec === 'V_VP9' ? vp9(extra, first)
    : codec === 'V_AV1' ? config('av01', extra) : undefined;
  if (decoder) return { config: { ...decoder, codedWidth: width, codedHeight: height }, turns: 0, list };
}
