// The web page reads a video's own frame rate from its container (it never plays dropped media).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { OUT } from './helpers.ts';
import { passthroughArgs } from '../src/node/ffmpeg.ts';
import { detectFrameRate, mp4CutShort, mp4Rate } from '../web/src/framerate.ts';
import { timedRgbFrameHeader, timedRgbHeader } from '../src/node/timed-rgb.ts';

function make(name: string, rate: string, extra: string[]): string {
  const f = join(OUT, name);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=160x120:rate=${rate}`, '-t', '2', ...extra, f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return f;
}

for (const rate of ['24', '30', '30000/1001', '60000/1001', '60']) {
  const want = rate.includes('/') ? Number(rate.split('/')[0]) / Number(rate.split('/')[1]) : Number(rate);
  test(`frame rate from MP4 and WebM containers: ${rate}`, async () => {
    const tag = rate.replace('/', '_');
    for (const [ext, args] of [
      ['.mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']],
      ['.mov', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']],
      ['.mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']],
      ['.webm', ['-c:v', 'libvpx-vp9', '-b:v', '200k', '-deadline', 'realtime']],
    ] as const) {
      const f = make(`rate-${tag}-${args.length}${ext}`, rate, [...args]);
      const r = await detectFrameRate(await openAsBlob(f));
      assert.ok(r, `${ext} ${rate}: no rate`);
      assert.ok(Math.abs(r!.fps - want) < 0.01, `${ext} ${rate}: ${r!.fps}`);
      assert.ok(Math.abs(r!.maxFps - r!.fps) < 1e-9, `${ext} ${rate}: up to ${r!.maxFps}`);
    }
  });
}

test('fragmented MP4 and unknown containers give no rate (the page then warns)', async () => {
  const frag = make('rate-frag.mp4', '30', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov']);
  assert.equal(await detectFrameRate(await openAsBlob(frag)), null);
  assert.equal(await detectFrameRate(new Blob([new Uint8Array(64)])), null);
});

test('a cut MP4 is found by its sample tables, and data behind a whole one is not a cut', async () => {
  const file = make('rate-cut-short.mp4', '24', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']);
  const data = Buffer.from(await (await openAsBlob(file)).arrayBuffer());
  assert.equal(await mp4CutShort(new Blob([data])), 'whole');
  // The last 5 percent of the bytes gone: the sample tables still point at the missing chunks.
  const cut = data.subarray(0, Math.floor(data.length * 0.95));
  assert.equal(await mp4CutShort(new Blob([cut])), 'cut');
  // Data of the camera behind a whole video is no sign of a cut, whatever its first bytes look like,
  // even when they parse as a media box that declares bytes past the end of the file.
  for (const more of [
    Buffer.from('camera data, not a box'),
    Buffer.alloc(40),
    Buffer.from([0, 0, 0, 2, 9, 9, 9, 9, 9]),
    Buffer.concat([Buffer.from([0x7f, 0xff, 0xff, 0xff]), Buffer.from('mdat')]),
  ]) {
    assert.equal(await mp4CutShort(new Blob([data, more])), 'whole');
  }
});

test('the cut check runs on fragmented MP4, and a clean box border is not called a cut', async () => {
  const frag = make('rate-frag-cut.mp4', '30', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov']);
  const data = Buffer.from(await (await openAsBlob(frag)).arrayBuffer());
  assert.equal(await detectFrameRate(new Blob([data])), null); // no rate, as before
  // A fragmented recording stopped at a clean box border is not provably cut.
  assert.equal(await mp4CutShort(new Blob([data])), null);
  // Cut mid-box: a top level box declares bytes past the end, but with no readable sample table
  // the answer is 'maybe', never a proven cut.
  const cut = data.subarray(0, data.length - 7);
  assert.equal(await mp4CutShort(new Blob([cut])), 'maybe');
});

test('the cut check does not hang on the frame rate, and never walks a WebM', async () => {
  // One video track whose edit list the rate reader refuses, so detectFrameRate gives no rate at all.
  // The sample tables are still readable and decide the cut question on their own.
  const u32 = (...v: number[]) => {
    const b = Buffer.alloc(v.length * 4);
    v.forEach((x, i) => b.writeUInt32BE(x >>> 0, i * 4));
    return b;
  };
  const box = (type: string, ...parts: Buffer[]) => Buffer.concat([u32(8 + Buffer.concat(parts).length), Buffer.from(type), ...parts]);
  const full = (type: string, ...parts: Buffer[]) => box(type, u32(0), ...parts);
  const build = (mediaBytes: number) => {
    const ftyp = box('ftyp', Buffer.from('isom'), u32(0), Buffer.from('isom'));
    const elst = full('elst', u32(1, 1000, 0, 0x00010001)); // a speed change: the rate reader refuses it
    const stbl = box(
      'stbl',
      full('stsd', u32(1), box('avc1', u32(0, 1), Buffer.alloc(70))),
      full('stts', u32(1, 10, 40)),
      full('stsc', u32(1, 1, 10, 1)), // one chunk holding all 10 samples
      full('stsz', u32(100, 10)), // 100 bytes each
      full('stco', u32(1, 0)), // chunk offset patched below
    );
    const trak = box('trak', box('edts', elst), box('mdia', box('mdhd', u32(0, 0, 0, 1000, 0, 0)), box('hdlr', u32(0, 0), Buffer.from('vide'), u32(0, 0, 0)), box('minf', stbl)));
    const moov = box('moov', trak);
    const mdat = box('mdat', Buffer.alloc(mediaBytes));
    const file = Buffer.concat([ftyp, moov, mdat]);
    return { file, moovStart: ftyp.length, mdatPayload: ftyp.length + moov.length + 8 };
  };
  // Patch the single stco entry to the mdat payload: find the stco box inside moov and write the offset.
  const patch = (file: Buffer, moovStart: number, mdatPayload: number) => {
    const at = file.indexOf(Buffer.from('stco'), moovStart);
    assert.ok(at > 0, 'no stco box');
    file.writeUInt32BE(mdatPayload, at + 12); // fourcc, version/flags and entry count, then the first entry
  };
  const whole = build(1000);
  patch(whole.file, whole.moovStart, whole.mdatPayload);
  assert.equal(await detectFrameRate(new Blob([whole.file])), null); // the rate reader refuses the edit list
  assert.equal(await mp4CutShort(new Blob([whole.file])), 'whole');
  const short = build(1000);
  patch(short.file, short.moovStart, short.mdatPayload);
  const cut = short.file.subarray(0, short.file.length - 50); // the last half of the one chunk is gone
  assert.equal(await mp4CutShort(new Blob([cut])), 'cut');
  // WebM and Matroska are never walked for this check.
  const webm = make('rate-cut-check.webm', '24', ['-c:v', 'libvpx-vp9', '-b:v', '200k', '-deadline', 'realtime']);
  assert.equal(await mp4CutShort(await openAsBlob(webm)), null);
});

test('a short burst of fast frames in a variable frame rate MP4 sets the fastest rate', async () => {
  // 60 s at 30 fps with 12 frames at 60 fps after 10 s: under 1% of the frames, so a percentile missed it
  const base = make('rate-burst-base.mp4', '30', ['-t', '60', '-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p', '-video_track_timescale', '600']);
  const f = join(OUT, 'rate-burst.mp4');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', base, '-c', 'copy', '-bsf:v', "setts=ts='if(lt(N\\,300)\\,N/30\\,if(lt(N\\,312)\\,10+(N-300)/60\\,10.2+(N-312)/30))/TB'", f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const rate = await detectFrameRate(await openAsBlob(f));
  assert.ok(rate);
  assert.ok(Math.abs(rate!.fps - 30) < 0.01, String(rate!.fps));
  assert.ok(Math.abs(rate!.maxFps - 60) < 0.01, String(rate!.maxFps));
  // a single short frame (a timestamp glitch) is not a sustained rate
  const g = join(OUT, 'rate-glitch.mp4');
  const r2 = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', base, '-c', 'copy', '-bsf:v', "setts=ts='if(lt(N\\,300)\\,N/30\\,(N+0.5)/30)/TB'", g], { encoding: 'utf8' });
  assert.equal(r2.status, 0, r2.stderr);
  const gl = await detectFrameRate(await openAsBlob(g));
  assert.ok(gl && Math.abs(gl.maxFps - 30) < 0.01, String(gl?.maxFps));
});

/** The movie box of an MP4 with one video track, from its frame durations in milliseconds and any display offsets. */
function movie(durations: number[], offsets?: number[], timescale = 1000, listed = durations.length, color?: { primaries: number; transfer: number }): Uint8Array {
  const u32 = (...v: number[]) => {
    const b = Buffer.alloc(v.length * 4);
    v.forEach((x, i) => b.writeUInt32BE(x >>> 0, i * 4));
    return b;
  };
  const u16 = (...v: number[]) => {
    const b = Buffer.alloc(v.length * 2);
    v.forEach((x, i) => b.writeUInt16BE(x, i * 2));
    return b;
  };
  const box = (type: string, ...parts: Buffer[]) => Buffer.concat([u32(8 + Buffer.concat(parts).length), Buffer.from(type), ...parts]);
  const stts = box('stts', u32(0, durations.length, ...durations.flatMap((d) => [1, d])));
  const stsz = box('stsz', u32(0, 1, listed));
  const ctts = offsets ? [box('ctts', u32(0, offsets.length, ...offsets.flatMap((d) => [1, d])))] : [];
  const stsd = color
    ? [box('stsd', u32(0, 1), box('avc1', Buffer.alloc(78), box('colr', Buffer.from('nclx'), u16(color.primaries, color.transfer, 9), Buffer.from([0]))))]
    : [];
  return box('trak', box('mdia', box('mdhd', u32(0, 0, 0, timescale, 0, 0)), box('hdlr', u32(0, 0), Buffer.from('vide'), u32(0, 0, 0)), box('minf', box('stbl', stts, ...stsd, ...ctts, stsz))));
}

test('HDR color metadata is read from synthetic MP4 and WebM containers', async () => {
  const pq = mp4Rate(movie(new Array(48).fill(40), undefined, 1000, 48, { primaries: 9, transfer: 16 }));
  assert.equal(pq?.primaries, 'bt2020');
  assert.equal(pq?.transfer, 'smpte2084');
  const hlg = mp4Rate(movie(new Array(48).fill(40), undefined, 1000, 48, { primaries: 9, transfer: 18 }));
  assert.equal(hlg?.transfer, 'arib-std-b67');

  const size = (length: number) => {
    let bytes = 1;
    while (length >= 2 ** (7 * bytes) - 1) bytes++;
    const out = Buffer.alloc(bytes);
    out.writeUIntBE(length + 2 ** (7 * bytes), 0, bytes);
    return out;
  };
  const element = (id: string, ...parts: Buffer[]) => Buffer.concat([
    Buffer.from(id, 'hex'),
    size(parts.reduce((length, part) => length + part.length, 0)),
    ...parts,
  ]);
  const integer = (id: string, value: number) => {
    const out = Buffer.alloc(8);
    out.writeBigUInt64BE(BigInt(value));
    const first = out.findIndex((byte) => byte !== 0);
    return element(id, out.subarray(first < 0 ? 7 : first));
  };
  const colour = element('55b0', integer('55bb', 9), integer('55ba', 16), integer('55b1', 9));
  const track = element('ae', integer('d7', 1), integer('83', 1), integer('23e383', 41666666), element('e0', colour));
  const file = new Blob([element('1a45dfa3'), element('18538067', element('1654ae6b', track))]);
  const webm = await detectFrameRate(file);
  assert.equal(webm?.primaries, 'bt2020');
  assert.equal(webm?.transfer, 'smpte2084');
});

test('short frames between long ones set the fastest rate, so a strobe is not taken for a slow video', () => {
  // white for 33 ms, black for 125 ms: over 6 flashes a second, which 8 samples a second mostly miss
  const strobe = mp4Rate(movie(Array.from({ length: 41 }, (_, i) => (i % 2 ? 33 : 125))))!;
  assert.ok(Math.abs(strobe.maxFps - 1000 / 33) < 0.01, String(strobe.maxFps));
  // one or two short frames a second are not a rate, and neither is the rounding of 24 fps to milliseconds
  const rare = mp4Rate(movie(Array.from({ length: 80 }, (_, i) => (i % 8 === 7 ? 33 : 125))))!;
  assert.equal(rare.maxFps, 8);
  const rounded = mp4Rate(movie(Array.from({ length: 48 }, (_, i) => (i % 3 ? 42 : 41))))!;
  assert.equal(rounded.maxFps, rounded.fps);
});

test('a WebM with short frames between long ones is not taken for its average rate', async () => {
  // DefaultDuration holds one number, the average. Two pictures a second, and in the fourth second 10 flashes of 20 ms.
  const times = Array.from({ length: 34 }, (_, i) => (i < 6 ? i * 500 : i < 26 ? 3000 + Math.floor((i - 6) / 2) * 100 + (i % 2) * 20 : (i - 18) * 500));
  const file = (ms: number[], average: number) => new Blob([
    timedRgbHeader(2, 2, average),
    ...ms.map((t) => Buffer.concat([timedRgbFrameHeader(12, t * 1000, 1000), Buffer.alloc(12)])),
  ]);
  const strobe = await detectFrameRate(file(times, 8 / 34));
  assert.ok(Math.abs(strobe!.fps - 4.25) < 0.01, String(strobe!.fps));
  assert.ok(strobe!.maxFps > 45 && strobe!.maxFps <= 50, String(strobe!.maxFps));
  // a constant rate whose times are rounded to 1 ms, stored out of order, stays what it is
  const steady = await detectFrameRate(file(Array.from({ length: 60 }, (_, i) => Math.round(((i ^ 1) * 1000) / 45)), 1 / 45));
  assert.equal(steady!.maxFps, steady!.fps);
});

test('fragmented MP4 with samples in the movie box still has unknown frame rate', async () => {
  // Without empty_moov, the sample table describes only the first group of pictures.
  // The first second plays at 24 fps and the rest at 48 fps.
  const file = make('rate-frag-initial.mp4', '48', [
    '-vf', 'setpts=N+min(N\\,24)', ...passthroughArgs(), '-c:v', 'libx264', '-bf', '0', '-g', '24', '-movflags', 'frag_keyframe',
  ]);
  assert.equal(await detectFrameRate(await openAsBlob(file)), null);
});

test('three brief frames count even with other short frames between them', () => {
  // A 25 fps clip with four 10 ms flashes. The 25 ms frames are also under
  // two thirds of the median but should not hide the faster flashes.
  const rate = mp4Rate(movie([...Array(32).fill(40), ...Array(4).fill([10, 40, 25, 40]).flat()]))!;
  assert.equal(rate.fps, 25);
  assert.equal(rate.maxFps, 100);
});

test('Matroska block times count when TrackType comes before TrackNumber', async () => {
  const header = timedRgbHeader(2, 2, 1 / 25);
  const offset = header.indexOf(Buffer.from('d7810173c58101838101', 'hex'));
  assert.ok(offset >= 0);
  header.set(Buffer.from('83810173c58101d78101', 'hex'), offset);
  const times = [0, 40, 80, 90, 100, 110, 120, 160, 200];
  const file = new Blob([header, ...times.map((ms, i) => Buffer.concat([
    timedRgbFrameHeader(12, ms * 1000, ((times[i + 1] ?? 240) - ms) * 1000), Buffer.alloc(12),
  ]))]);
  const rate = await detectFrameRate(file);
  assert.ok(rate && rate.maxFps > 60, JSON.stringify(rate));
});

test('reordered MP4 frames use presentation intervals for the sampling warning', async () => {
  const base = make('rate-reorder-base.mp4', '25', [
    '-c:v', 'libx264', '-x264-params', 'bframes=2:b-adapt=0', '-video_track_timescale', '1000',
  ]);
  // Leave the decode clock alone. Delay every other picture in the first
  // second by 30 ms, so it shows for only 10 ms before the next picture.
  const file = join(OUT, 'rate-reorder.mp4');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', base, '-c', 'copy',
    '-bsf:v', "setts=pts='PTS+30*lt(PTS,1000)*mod(PTS/40,2)'", '-video_track_timescale', '1000', file],
    { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const packets = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'packet=pts', '-of', 'json', file], { encoding: 'utf8' });
  const pts: number[] = JSON.parse(packets.stdout).packets.map((p: { pts: number }) => p.pts);
  assert.ok(pts.some((t, i) => t < pts[i - 1]));
  assert.deepEqual(pts.sort((a, b) => a - b).slice(0, 7), [0, 70, 80, 150, 160, 230, 240]);
  const rate = await detectFrameRate(await openAsBlob(file));
  assert.equal(rate?.fps, 25);
  assert.equal(rate?.maxFps, 100);
});

test('unusual display offsets do not hide the rate', () => {
  const steady = Array(60).fill(20);
  const read = (offsets: number[], durations = steady) => mp4Rate(movie(durations, offsets));
  // QuickTime files have negative offsets in version 0, which calls them unsigned.
  const { frames, ...rate } = read(Array.from({ length: 60 }, (_, i) => [0, 20, -20][i % 3]))!;
  assert.deepEqual(rate, { fps: 50, maxFps: 50, container: 'mp4' });
  assert.equal(frames?.to, 60);
  // Frames without an offset are shown at their decode time.
  for (const some of [[], [0, 0, 0]]) assert.equal(read(some)?.maxFps, 50);
  // Two frames at one time show as one, and a frame without a duration shifts no other.
  assert.equal(read([20, ...Array(59).fill(0)])?.fps, 50);
  assert.equal(read(Array(61).fill(0), [20, 0, ...Array(59).fill(20)])?.maxFps, 50);
});

test('a double speed movie edit cannot use the unedited sampling rate', async () => {
  for (const ext of ['mp4', 'mov']) {
    const file = make('rate-edit.' + ext, '40', ['-c:v', 'libx264', '-bf', '0', '-use_editlist', '1']);
    const data = Buffer.from(await (await openAsBlob(file)).arrayBuffer());
    const edit = data.indexOf('elst');
    assert.ok(edit > 0);
    assert.equal(data.readUInt32BE(edit + 8), 1);
    const rate = edit + (data[edit + 4] === 1 ? 28 : 20);
    assert.equal(data.readUInt32BE(rate), 65536);
    data.writeUInt32BE(2 * 65536, rate);
    assert.equal(await detectFrameRate(new Blob([data])), null);
  }
});

test('a truncated edit list header cannot establish the video rate', async () => {
  const file = make('rate-short-edit.mp4', '25', ['-c:v', 'libx264', '-bf', '0', '-use_editlist', '1']);
  const data = Buffer.from(await (await openAsBlob(file)).arrayBuffer());
  const edit = data.indexOf('elst');
  assert.ok(edit > 0);
  const size = data.readUInt32BE(edit - 4);
  // The last byte of the entry count is missing. The next box starts with a zero byte.
  data.writeUInt32BE(15, edit - 4);
  data.writeUInt32BE(size - 15, edit + 11);
  data.write('free', edit + 15);
  assert.equal(await detectFrameRate(new Blob([data])), null);
});

test('a video that starts after its sound keeps its rate', async () => {
  // The delay is an empty entry in the edit list, before the entry for the video.
  const video = make('rate-delay-video.mp4', '25', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
  const file = join(OUT, 'rate-delay.mp4');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=3', '-itsoffset', '0.2', '-i', video,
    '-map', '1:v', '-map', '0:a', '-c:v', 'copy', '-c:a', 'aac', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const data = Buffer.from(await (await openAsBlob(file)).arrayBuffer());
  const edit = data.indexOf('elst');
  assert.equal(data.readUInt32BE(edit + 8), 2);
  assert.equal(data.readInt32BE(edit + (data[edit + 4] === 1 ? 24 : 16)), -1);
  const rate = await detectFrameRate(new Blob([data]));
  assert.ok(rate && Math.abs(rate.fps - 25) < 0.01, String(rate?.fps));
  // Two entries that both show video can cut a hold short.
  data.writeInt32BE(0, edit + (data[edit + 4] === 1 ? 24 : 16));
  if (data[edit + 4] === 1) data.writeInt32BE(0, edit + 20);
  assert.equal(await detectFrameRate(new Blob([data])), null);
});

const round = (times?: Float64Array) => Array.from(times ?? [], (t) => Math.round(t * 1e4) / 1e4);

test('the time of every MP4 frame is read, in the order shown', () => {
  assert.deepEqual(round(mp4Rate(movie([50, 80, 20, 40]))!.frames?.at), [0, 0.05, 0.13, 0.15]);
  // B frames are stored out of order: shown at 40, 160, 80 and 120 ms.
  assert.deepEqual(round(mp4Rate(movie([40, 40, 40, 40], [40, 120, 0, 0]))!.frames?.at), [0.04, 0.08, 0.12, 0.16]);
  assert.equal(mp4Rate(movie([1, 1, 1], undefined, 120))!.frames?.at[1], 1 / 120);
  // A list that does not cover every picture in the file proves nothing about the others.
  assert.equal(mp4Rate(movie([40, 40, 40], undefined, 1000, 4))!.frames, null);
});

test('an edit list moves the times and says which frames it leaves out', async () => {
  const base = make('times-edit.mp4', '25', ['-c:v', 'libx264', '-x264-params', 'bframes=2:b-adapt=0', '-pix_fmt', 'yuv420p', '-video_track_timescale', '1000']);
  const whole = (await detectFrameRate(await openAsBlob(base)))!.frames!;
  assert.deepEqual(round(whole.at).slice(0, 3), [0, 0.04, 0.08]);
  assert.deepEqual([whole.from, whole.to], [0, 50]);
  const data = Buffer.from(await (await openAsBlob(base)).arrayBuffer());
  const edit = data.indexOf('elst');
  assert.equal(data.readUInt32BE(edit + 4), 0);
  data.writeUInt32BE(1000, edit + 12); // one second is shown
  data.writeInt32BE(data.readInt32BE(edit + 16) + 100, edit + 16); // from 100 ms, inside the third frame
  const cut = (await detectFrameRate(new Blob([data])))!.frames!;
  assert.deepEqual(round(cut.at).slice(0, 4), [-0.1, -0.06, -0.02, 0.02]);
  assert.deepEqual([cut.from, cut.to], [3, 28]);
});

test('a WebM without a frame rate still gives the time of every frame', async () => {
  const times = [0, 40, 70, 200];
  const file = (extra: Buffer[] = []) => new Blob([
    timedRgbHeader(2, 2), ...times.map((t) => Buffer.concat([timedRgbFrameHeader(12, t * 1000, 1000), Buffer.alloc(12)])), ...extra,
  ]);
  const rate = await detectFrameRate(file());
  assert.deepEqual(round(rate?.frames?.at), [0, 0.04, 0.07, 0.2]);
  assert.equal(rate?.maxFps, Infinity);
  // What cannot be read could hold more frames.
  assert.equal(await detectFrameRate(file([Buffer.alloc(16)])), null);
});

test('a VP8 picture that is never shown is not a frame to read', async () => {
  const header = timedRgbHeader(2, 2, 0.04);
  const name = Buffer.from('868e565f554e434f4d50524553534544', 'hex'); // CodecID V_UNCOMPRESSED
  const at = header.indexOf(name);
  assert.ok(at > 0);
  // The same length again: CodecID V_VP8, then an element to skip.
  header.set(Buffer.concat([Buffer.from('8685565f565038ec87', 'hex'), Buffer.alloc(7)]), at);
  const frame = (ms: number, first: number) => Buffer.concat([timedRgbFrameHeader(12, ms * 1000, 1000), Buffer.from([first]), Buffer.alloc(11)]);
  const rate = await detectFrameRate(new Blob([header, frame(0, 0x10), frame(40, 0x11), frame(41, 0x01), frame(80, 0x11)]));
  assert.deepEqual(round(rate?.frames?.at), [0, 0.04, 0.08]);
});

// Synthetic MP4 builders for the cut-check tests below: every box is written by hand, no ffmpeg needed.
const cutU32 = (...v: number[]) => {
  const b = Buffer.alloc(v.length * 4);
  v.forEach((x, i) => b.writeUInt32BE(x >>> 0, i * 4));
  return b;
};
const cutBox = (type: string, ...parts: Buffer[]) => Buffer.concat([cutU32(8 + Buffer.concat(parts).length), Buffer.from(type), ...parts]);
const cutFull = (type: string, ...parts: Buffer[]) => cutBox(type, cutU32(0), ...parts);

/** A sample description entry whose data reference index is `ref`. */
const cutDesc = (kind: string, ref: number) => {
  const payload = Buffer.alloc(kind === 'soun' ? 28 : 78);
  payload.writeUInt16BE(ref, 6);
  return cutBox(kind === 'soun' ? 'mp4a' : 'avc1', payload);
};

/** A version 0 sound description, with the fields the cut check reads. */
const cutSound = (type: string, channels: number, bits: number, compressionId = 0) => {
  const payload = Buffer.alloc(28);
  payload.writeUInt16BE(1, 6);
  payload.writeUInt16BE(channels, 16);
  payload.writeUInt16BE(bits, 18);
  payload.writeInt16BE(compressionId, 20);
  return cutBox(type, payload);
};

/** A dref entry: its flags say whether the data is inside this file. */
const cutUrl = (self: boolean, type = 'url ') => cutBox(type, cutU32(self ? 1 : 0));

/** One track: handler `kind`, one sample description, optional dinf/dref entries, `chunks` stco offsets, and
 *  sample `sizes` in stsz, or in stz2 at `field` bits each. `uniform` states one size for all of them. `stbl`
 *  false leaves out the sample table, `stco` false the chunk offsets. `desc` replaces the sample description and
 *  `use` is the number of the one the samples name. */
const cutTrack = (o: {
  kind: string;
  ref?: number;
  dref?: Buffer[];
  chunks?: number[];
  sizes?: number[];
  field?: number;
  stbl?: boolean;
  stco?: boolean;
  desc?: Buffer;
  use?: number;
  uniform?: number;
}): Buffer => {
  const minf: Buffer[] = [];
  if (o.dref) minf.push(cutBox('dinf', cutFull('dref', cutU32(o.dref.length), ...o.dref)));
  if (o.stbl !== false) {
    const stbl: Buffer[] = [cutFull('stsd', cutU32(1), o.desc ?? cutDesc(o.kind, o.ref ?? 1))];
    if (o.chunks && o.sizes) {
      stbl.push(cutFull('stsc', cutU32(1), cutU32(1, o.sizes.length / Math.max(1, o.chunks.length), o.use ?? 1)));
      if (o.field) {
        const head = Buffer.alloc(12);
        head[7] = o.field;
        head.writeUInt32BE(o.sizes.length, 8);
        let data: Buffer;
        if (o.field === 16) {
          data = Buffer.alloc(o.sizes.length * 2);
          o.sizes.forEach((s, i) => data.writeUInt16BE(s, i * 2));
        } else if (o.field === 8) data = Buffer.from(o.sizes);
        else {
          data = Buffer.alloc(Math.ceil(o.sizes.length / 2));
          o.sizes.forEach((s, i) => { data[i >> 1] |= (s & 0xf) << (i % 2 ? 0 : 4); });
        }
        stbl.push(cutBox('stz2', head, data));
      } else if (o.uniform) stbl.push(cutFull('stsz', cutU32(o.uniform, o.sizes.length)));
      else stbl.push(cutFull('stsz', cutU32(0), cutU32(o.sizes.length), ...o.sizes.map((s) => cutU32(s))));
      if (o.stco !== false) stbl.push(cutFull('stco', cutU32(o.chunks.length), ...o.chunks.map((c) => cutU32(c))));
    }
    minf.push(cutBox('stbl', ...stbl));
  }
  return cutBox('trak', cutBox('mdia', cutBox('hdlr', cutU32(0, 0), Buffer.from(o.kind), cutU32(0, 0, 0)), cutBox('minf', ...minf)));
};

/** A whole file: ftyp, one moov with the tracks `make` builds, and an mdat of `media` bytes. `at` is the mdat
 *  payload offset, for chunk offsets that point into the file. */
const cutFile = (make: (at: number) => Buffer[], media: number): Buffer => {
  const ftyp = cutBox('ftyp', Buffer.from('isom'), cutU32(0), Buffer.from('isom'));
  const probe = cutBox('moov', ...make(0));
  const at = ftyp.length + probe.length + 8;
  const moov = cutBox('moov', ...make(at));
  if (moov.length !== probe.length) throw new Error('moov size changed between passes');
  return Buffer.concat([ftyp, moov, cutBox('mdat', Buffer.alloc(media))]);
};

test('a data reference into another file makes the cut answer unknown, never a cut', async () => {
  // One video track, ten 100-byte samples in one chunk at offset 5000, past the end of these small files.
  const track = (dref: Buffer[] | undefined, at: number) => cutTrack({ kind: 'vide', dref, chunks: [at], sizes: Array(10).fill(100) });
  const past = 5000;
  // The dref entry says the samples live in another file, so the offsets prove nothing about this one.
  assert.equal(await mp4CutShort(new Blob([cutFile(() => [track([cutUrl(false)], past)], 100)])), null);
  // A self-contained reference, or no dref at all, keeps the answer the offsets give.
  assert.equal(await mp4CutShort(new Blob([cutFile(() => [track([cutUrl(true)], past)], 100)])), 'cut');
  assert.equal(await mp4CutShort(new Blob([cutFile(() => [track(undefined, past)], 100)])), 'cut');
  // QuickTime writes its own files with an alis entry that has the same flag.
  assert.equal(await mp4CutShort(new Blob([cutFile(() => [track([cutUrl(true, 'alis')], past)], 100)])), 'cut');
  assert.equal(await mp4CutShort(new Blob([cutFile((at) => [track([cutUrl(true, 'alis')], at)], 2000)])), 'whole');
  assert.equal(await mp4CutShort(new Blob([cutFile(() => [track([cutUrl(false, 'alis')], past)], 100)])), null);
  // Offsets inside the file prove nothing either when the reference points elsewhere.
  assert.equal(await mp4CutShort(new Blob([cutFile((at) => [track([cutUrl(false)], at)], 2000)])), null);
  // An external track cannot turn a healthy self-contained track into a cut.
  assert.equal(await mp4CutShort(new Blob([cutFile((at) => [
    track([cutUrl(false)], past),
    cutTrack({ kind: 'soun', chunks: [at], sizes: Array(10).fill(100) }),
  ], 2000)])), null);
});

test('stz2 tables are read like stsz, and an unreadable audio track forbids a whole answer', async () => {
  const video = (at: number) => cutTrack({ kind: 'vide', chunks: [at], sizes: Array(10).fill(100) });
  // Video whole, audio in stz2 with its bytes past the end: only the table form differs from stsz.
  assert.equal(await mp4CutShort(new Blob([cutFile((at) => [
    video(at),
    cutTrack({ kind: 'soun', chunks: [5000], sizes: Array(10).fill(100), field: 8 }),
  ], 2000)])), 'cut');
  // The same audio inside the file is whole, in stz2 as in stsz.
  assert.equal(await mp4CutShort(new Blob([cutFile((at) => [
    video(at),
    cutTrack({ kind: 'soun', chunks: [at + 500], sizes: Array(10).fill(100), field: 8 }),
  ], 2000)])), 'whole');
  // 4-bit and 16-bit stz2 sizes read the same way.
  for (const field of [4, 16]) {
    const sizes = Array(10).fill(field === 4 ? 9 : 100);
    assert.equal(await mp4CutShort(new Blob([cutFile(() => [cutTrack({ kind: 'vide', chunks: [5000], sizes, field })], 100)])), 'cut');
  }
  // An audio track whose tables cannot be read (no chunk offsets) forbids 'whole' from the video alone.
  assert.equal(await mp4CutShort(new Blob([cutFile((at) => [
    video(at),
    cutTrack({ kind: 'soun', chunks: [at], sizes: Array(10).fill(100), stco: false }),
  ], 2000)])), null);
  // A track of another kind without tables changes nothing.
  assert.equal(await mp4CutShort(new Blob([cutFile((at) => [video(at), cutTrack({ kind: 'text', stbl: false })], 2000)])), 'whole');
  // An stz2 field size that is not 4, 8 or 16 cannot be read.
  assert.equal(await mp4CutShort(new Blob([cutFile((at) => [
    video(at),
    cutTrack({ kind: 'soun', chunks: [5000], sizes: Array(10).fill(100), field: 32 }),
  ], 2000)])), null);
});

test('a zero-byte sample references no data, so its chunk offset is not a cut', async () => {
  // One sample of zero bytes in a chunk past the end: no byte is missing.
  assert.equal(await mp4CutShort(new Blob([cutFile(() => [cutTrack({ kind: 'vide', chunks: [5000], sizes: [0] })], 100)])), null);
  // A zero-byte chunk beside a real one: only the real bytes count.
  assert.equal(await mp4CutShort(new Blob([cutFile((at) => [cutTrack({ kind: 'vide', chunks: [5000, at], sizes: [0, 100] })], 2000)])), 'whole');
});

test('old compressed QuickTime sound counts samples, not bytes, so it proves no cut', async () => {
  const video = (at: number) => cutTrack({ kind: 'vide', chunks: [at], sizes: Array(10).fill(100) });
  const sound = (desc: Buffer, at: number, uniform: number) => cutTrack({ kind: 'soun', desc, chunks: [at], sizes: Array(6000).fill(uniform), uniform });
  const answer = (desc: Buffer, uniform = 1) => mp4CutShort(new Blob([cutFile((at) => [video(at), sound(desc, at + 1000, uniform)], 2000)]));
  // 6000 samples of MACE 6:1 take 1000 bytes, all in the file. The table states 6000 sizes of one byte.
  assert.equal(await answer(cutSound('MAC6', 1, 16)), null);
  assert.equal(await answer(cutSound('ima4', 2, 16, -1)), null);
  // Older writers state one byte for 16 bit sound too.
  assert.equal(await answer(cutSound('twos', 2, 16)), null);
  // Compression ID -2 says the sizes are real, and one byte a sample is right for 8 bit mono and for u-law.
  for (const desc of [cutSound('ima4', 1, 16, -2), cutSound('raw ', 1, 8), cutSound('ulaw', 1, 16)]) assert.equal(await answer(desc), 'cut');
  // Equal sizes above one byte are ordinary for ISO sound.
  assert.equal(await answer(cutSound('mp4a', 2, 16), 100), 'cut');
});

test('a sample description, a data reference or a chunk that is missing leaves the answer open', async () => {
  const sizes = Array(10).fill(100);
  const broken = [
    { use: 2 }, // the table names a second description, there is only one
    { ref: 2, dref: [cutUrl(true)] }, // the description names a second reference, there is only one
    { chunks: [] }, // ten samples and no chunk that holds them
  ];
  for (const part of broken) {
    for (const media of [100, 6000]) {
      assert.equal(await mp4CutShort(new Blob([cutFile(() => [cutTrack({ kind: 'vide', chunks: [5000], sizes, ...part })], media)])), null);
    }
    // Beside a whole video, the sound that cannot be checked forbids 'whole'.
    assert.equal(await mp4CutShort(new Blob([cutFile((at) => [
      cutTrack({ kind: 'vide', chunks: [at], sizes }),
      cutTrack({ kind: 'soun', chunks: [at], sizes, ...part }),
    ], 2000)])), null);
  }
  // A sound track without any sample is an ordinary empty track.
  assert.equal(await mp4CutShort(new Blob([cutFile((at) => [
    cutTrack({ kind: 'vide', chunks: [at], sizes }),
    cutTrack({ kind: 'soun', chunks: [], sizes: [] }),
  ], 2000)])), 'whole');
});
