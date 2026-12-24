// A streaming Matroska input for ffmpeg. Rawvideo pipes have no timestamps.
// Element IDs and V_UNCOMPRESSED follow https://www.matroska.org/technical/elements.html.
export const TICKS_PER_SECOND = 1_000_000;

function size(length: number): Buffer {
  // EBML sizes reserve the all-ones value for "unknown".
  let bytes = 1;
  while (length >= 2 ** (7 * bytes) - 1) bytes++;
  const out = Buffer.alloc(bytes);
  out.writeUIntBE(length + 2 ** (7 * bytes), 0, bytes);
  return out;
}

function header(id: string, length: number): Buffer {
  return Buffer.concat([Buffer.from(id, 'hex'), size(length)]);
}

function element(id: string, ...parts: Buffer[]): Buffer {
  return Buffer.concat([header(id, parts.reduce((length, part) => length + part.length, 0)), ...parts]);
}

function integer(id: string, value: number): Buffer {
  const out = Buffer.alloc(8);
  out.writeBigUInt64BE(BigInt(value));
  const first = out.findIndex((byte) => byte !== 0);
  return element(id, out.subarray(first < 0 ? 7 : first));
}

export function timedRgbHeader(width: number, height: number, nominalDuration?: number): Buffer {
  const app = Buffer.from('Stillfield');
  return Buffer.concat([
    element('1a45dfa3', // EBML header
      integer('4286', 1), integer('42f7', 1), integer('42f2', 4), integer('42f3', 8),
      element('4282', Buffer.from('matroska')), integer('4287', 4), integer('4285', 2)),
    Buffer.from('18538067ff', 'hex'), // Segment of unknown size
    element('1549a966', integer('2ad7b1', 1000), element('4d80', app), element('5741', app)),
    element('1654ae6b', element('ae',
      integer('d7', 1), integer('73c5', 1), integer('83', 1),
      ...(nominalDuration ? [integer('23e383', Math.max(1, Math.round(nominalDuration * 1e9)))] : []),
      element('86', Buffer.from('V_UNCOMPRESSED')),
      element('e0', integer('b0', width), integer('ba', height),
        element('2eb524', Buffer.from([0x52, 0x47, 0x42, 24]))))), // packed RGB24
  ]);
}

/** A cluster per frame avoids signed 16-bit relative timestamps. Send pixels separately to avoid copying them. */
export function timedRgbFrameHeader(length: number, timestamp: number, duration: number): Buffer {
  const time = integer('e7', timestamp);
  const hold = integer('9b', duration);
  const blockPrefix = Buffer.from([0x81, 0, 0, 0]); // track 1, relative time 0, no flags
  const block = header('a1', blockPrefix.length + length);
  const group = header('a0', hold.length + block.length + blockPrefix.length + length);
  const cluster = header('1f43b675', time.length + group.length + hold.length + block.length + blockPrefix.length + length);
  return Buffer.concat([cluster, time, group, hold, block, blockPrefix]);
}
