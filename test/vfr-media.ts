// Build a tiny H.264 MP4 whose sample table has the invented holds used by the VFR regression.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function writeVariableRateClip(root: string): string {
  const durations = [50, 80, 50, 20, 40, 150, 30, 90];
  const totalMs = durations.reduce((a, b) => a + b, 0);
  const width = 32;
  const height = 32;
  const raw = join(root, 'frames.rgb');
  const original = join(root, 'original.mp4');
  const file = join(root, 'variable.mp4');
  const frames: Buffer[] = [];
  for (let i = 0; i < durations.length; i++) {
    const data = Buffer.alloc(width * height * 3);
    if (i % 2) data.fill(255);
    frames.push(data);
  }
  writeFileSync(raw, Buffer.concat(frames));
  const encoded = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-r', '20', '-i', raw,
    '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p', '-video_track_timescale', '1000', '-use_editlist', '0', original], { encoding: 'utf8' });
  if (encoded.status !== 0) throw new Error(encoded.stderr);

  const makeBox = (type: string, payload: Buffer): Buffer => {
    const out = Buffer.alloc(8 + payload.length);
    out.writeUInt32BE(out.length, 0);
    out.write(type, 4, 'latin1');
    payload.copy(out, 8);
    return out;
  };
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
  function editPayload(type: string, payload: Buffer, movieTimescale: number): Buffer {
    if (type === 'stts') {
      const out = Buffer.alloc(8 + durations.length * 8);
      out.writeUInt32BE(durations.length, 4);
      durations.forEach((duration, i) => {
        out.writeUInt32BE(1, 8 + i * 8);
        out.writeUInt32BE(duration, 12 + i * 8);
      });
      return makeBox(type, out);
    }
    if (type === 'mdhd' || type === 'mvhd') {
      const out = Buffer.from(payload);
      const timescale = out.readUInt32BE(12);
      out.writeUInt32BE(Math.round(totalMs * timescale / 1000), 16);
      return makeBox(type, out);
    }
    if (type === 'tkhd') {
      const out = Buffer.from(payload);
      out.writeUInt32BE(Math.round(totalMs * movieTimescale / 1000), 20);
      return makeBox(type, out);
    }
    if (containers.has(type)) {
      const parts: Buffer[] = [];
      for (let p = 0; p < payload.length;) {
        const size = payload.readUInt32BE(p);
        const childType = payload.toString('latin1', p + 4, p + 8);
        if (size < 8 || p + size > payload.length) throw new Error(`bad ${type} child ${childType}`);
        const child = payload.subarray(p + 8, p + size);
        parts.push(containers.has(childType) || ['stts', 'mdhd', 'mvhd', 'tkhd'].includes(childType)
          ? editPayload(childType, child, movieTimescale)
          : payload.subarray(p, p + size));
        p += size;
      }
      return makeBox(type, Buffer.concat(parts));
    }
    return makeBox(type, payload);
  }

  const bytes = readFileSync(original);
  let moovStart = -1;
  let moovSize = 0;
  let previousType = '';
  for (let p = 0; p < bytes.length;) {
    const size = bytes.readUInt32BE(p);
    const type = bytes.toString('latin1', p + 4, p + 8);
    if (size < 8 || p + size > bytes.length) throw new Error(`bad top-level box ${type}`);
    if (type === 'moov') {
      moovStart = p;
      moovSize = size;
      break;
    }
    previousType = type;
    p += size;
  }
  if (moovStart < 0 || previousType !== 'mdat') throw new Error(`expected mdat before moov, got ${previousType}`);
  const moovPayload = bytes.subarray(moovStart + 8, moovStart + moovSize);
  const mvhdAt = moovPayload.indexOf('mvhd');
  if (mvhdAt < 0) throw new Error('no mvhd');
  const movieTimescale = moovPayload.readUInt32BE(mvhdAt + 16);
  const newMoov = editPayload('moov', moovPayload, movieTimescale);
  writeFileSync(file, Buffer.concat([bytes.subarray(0, moovStart), newMoov, bytes.subarray(moovStart + moovSize)]));
  return file;
}

/** A steady gray 30 fps clip with one 133 ms hold and no shorter hold. */
export function writeLongFreezeClip(root: string): string {
  const file = join(root, 'freeze.mp4');
  const encoded = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=gray:s=32x32:r=30',
    '-vf', 'setpts=PTS+if(gte(N\\,4)\\,0.1/TB\\,0)', '-frames:v', '8', '-fps_mode', 'passthrough',
    '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p', '-video_track_timescale', '1000', '-use_editlist', '0', file], { encoding: 'utf8' });
  if (encoded.status !== 0) throw new Error(encoded.stderr);
  return file;
}

const webmEncoder = ['-c:v', 'libvpx-vp9', '-b:v', '200k', '-deadline', 'realtime', '-auto-alt-ref', '0', '-pix_fmt', 'yuv420p'];

function encode(args: string[]): void {
  const encoded = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (encoded.status !== 0) throw new Error(encoded.stderr);
}

/** A real, steady gray clip. MP4 uses a coarse 1 kHz track clock by default; WebM uses its normal millisecond clock. */
export function writeSteadyClip(root: string, rate: string, ext: 'webm' | 'mp4', timescale = 1000): string {
  const suffix = ext === 'mp4' && timescale !== 1000 ? `-${timescale}` : '';
  const file = join(root, `steady-${rate.replace(/[^a-z0-9]+/gi, '_')}${suffix}.${ext}`);
  const output = ext === 'webm' ? webmEncoder : ['-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p', '-video_track_timescale', String(timescale), '-use_editlist', '0'];
  encode(['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=gray:s=32x32:r=${rate}`, '-frames:v', '31', '-fps_mode', 'passthrough', ...output, file]);
  return file;
}

/** A real 30 fps clip with one 20 ms hold between its fourth and fifth pictures. */
export function writeShortHoldClip(root: string, ext: 'webm' | 'mp4'): string {
  const base = writeSteadyClip(root, '30', ext);
  const file = join(root, `short-hold.${ext}`);
  // Change packet timestamps after encoding, so the encoder cannot quantize the invented hold back to 30 fps.
  const output = ext === 'mp4' ? ['-fps_mode', 'passthrough', '-video_track_timescale', '1000', '-use_editlist', '0'] : [];
  encode(['-v', 'error', '-y', '-i', base, '-c', 'copy', '-bsf:v', "setts=ts='if(eq(N\\,4)\\,120\\,TS)'", ...output, file]);
  return file;
}

/** Four one-frame flashes a second on even frames at 120 fps. Automated tests read verdicts only, never display them. */
export function writeFastFlashClip(root: string, ext: 'webm' | 'mp4'): string {
  const width = 32;
  const height = 32;
  const frames = 240;
  const raw = join(root, `fast-flash-${ext}.rgb`);
  const file = join(root, `fast-flash.${ext}`);
  const bytes = Buffer.alloc(width * height * 3 * frames);
  const frameBytes = width * height * 3;
  // At 60 fps the page aims at odd frames, which stay dark; reading every frame sees four flashes a second.
  for (let i = 2; i < frames; i += 30) bytes.fill(255, i * frameBytes, (i + 1) * frameBytes);
  writeFileSync(raw, bytes);
  const output = ext === 'webm' ? webmEncoder : ['-c:v', 'libx264', '-bf', '0', '-g', '1', '-pix_fmt', 'yuv420p', '-video_track_timescale', '120', '-use_editlist', '0'];
  encode(['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-r', '120', '-i', raw,
    '-frames:v', String(frames), '-fps_mode', 'passthrough', ...output, file]);
  return file;
}

/**
 * Pictures that each carry their own number, as 16 dark or light columns. `pts` is an ffmpeg expression in 1/`clock` s.
 * `size` 2 makes them twice as wide and high as 256 x 64, and `first` is the number of the first one.
 */
export function writeNumberedClip(file: string, frames: number, pts: string, clock: number, output: string[], size = 1, first = 0): string {
  const raw = `${file}.gray`;
  const width = 256 * size, height = 64 * size;
  const pictures = Buffer.alloc(width * height * frames);
  for (let i = 0; i < frames; i++) {
    const row = Buffer.alloc(width);
    for (let x = 0; x < width; x++) row[x] = ((first + i) >> (15 - Math.floor((x * 16) / width))) & 1 ? 200 : 40;
    for (let y = 0; y < height; y++) row.copy(pictures, (i * height + y) * width);
  }
  writeFileSync(raw, pictures);
  encode(['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${width}x${height}`, '-r', '1000', '-i', raw,
    '-vf', `settb=1/${clock},setpts='${pts}'`, '-fps_mode', 'passthrough', '-enc_time_base', `1:${clock}`, ...output, file]);
  return file;
}

/** 60 numbered pictures of 40 ms. From the 31st on they are twice as wide and high. */
export function writeResizedClip(root: string, output: string[]): string {
  const file = join(root, 'resized.webm');
  const parts = [0, 1].map((i) => writeNumberedClip(join(root, `part${i}.webm`), 30, 'N*40', 1000, output, i + 1, i * 30));
  const list = join(root, 'parts.txt');
  writeFileSync(list, parts.map((part) => `file '${part}'\nduration 1.2\n`).join(''));
  encode(['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', file]);
  return file;
}

/** The same video with a note to show it turned by 90 degrees. */
export function writeTurnedClip(file: string, source: string): string {
  encode(['-v', 'error', '-y', '-display_rotation', '90', '-i', source, '-c', 'copy', file]);
  return file;
}
