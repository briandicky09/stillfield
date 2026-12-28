// A first tfdt that is not 0, with no edit list that compensates: a saved part of a stream (the init
// segment and later fragments). The measurements behind these tests (browser times against the
// reader's, on this branch and on today's code) are in the report of this change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeClip } from './helpers.ts';
import { writeNumberedClip } from './vfr-media.ts';
import { dropFile } from './web-page.ts';
import { dropFirstFragments, numberedClip, packetCount, probeVideo, readNumbers, readerTimes, shiftTfdt } from './frag-media.ts';

const FLAGS = 'frag_keyframe+empty_moov+default_base_moof';

test('a saved part of a fragmented stream reads as the browser shows it, and a flashing one fails', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'stillfield-tfdt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // 6 s at 30 fps, one fragment a second; the first two fragment pairs are dropped at box borders,
  // so the first tfdt is 2 s and no edit list compensates (empty_moov writes none).
  const base = numberedClip(join(root, 'base.mp4'), 180, 30, { bf: 0, g: 30, movflags: FLAGS });
  const file = join(root, 'saved.mp4');
  writeFileSync(file, dropFirstFragments(readFileSync(base), 2));
  const total = packetCount(file);

  // The reader's first and last frame times must equal what the browser shows, or the page would
  // seek to wrong places and could pass a flash.
  const browserSays = await probeVideo(file);
  const reader = await readerTimes(file);
  assert.ok(reader && reader.frames, 'no frame times from the saved part');
  assert.ok(browserSays.firstTS !== null && browserSays.lastTS !== null, 'the browser did not name its frames');
  assert.ok(Math.abs(reader.frames.first - browserSays.firstTS) < 0.05, `reader first ${reader.frames.first} but browser shows ${browserSays.firstTS}`);
  assert.ok(Math.abs(reader.frames.last - browserSays.lastTS) < 0.05, `reader last ${reader.frames.last} but browser shows ${browserSays.lastTS}`);

  // Every remaining frame is looked at.
  const r = await readNumbers(file);
  assert.equal(r.error, '', 'the page errored on the file');
  assert.equal(new Set(r.numbers).size, total, `only ${new Set(r.numbers).size} of ${total} frames looked at`);

  // The same cut applied to a clip that flashes at 4 Hz: it fails in the page.
  const flashBase = join(root, 'flash-base.mp4');
  const enc = spawnSync(
    'ffmpeg',
    [
      '-v', 'error', '-y', '-i', await writeClip('fail-full-4hz', '.mp4'),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-bf', '0', '-g', '12', '-x264-params', 'scenecut=0',
      '-pix_fmt', 'yuv420p', '-video_track_timescale', '30000', '-movflags', FLAGS, flashBase,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(enc.status, 0, enc.stderr);
  const flashFile = join(root, 'saved-flash.mp4');
  writeFileSync(flashFile, dropFirstFragments(readFileSync(flashBase), 2));
  const f = await dropFile(flashFile, undefined, undefined, 90000);
  assert.deepEqual(f.errors, []);
  assert.equal(f.verdict, 'Fail', f.reasons);
});

test('a fragmented file whose frames all start 1000 s in still reads their times', async (t) => {
  // Only the reader is checked here, not the page: every frame starts after the 300 s the page
  // screens, which is a separate problem described in the report of this change.
  const root = mkdtempSync(join(tmpdir(), 'stillfield-tfdt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = numberedClip(join(root, 'base.mp4'), 180, 30, { bf: 0, g: 30, movflags: FLAGS });
  const before = await readerTimes(base);
  assert.ok(before && before.frames, 'no frame times from the base file');
  const shifted = join(root, 'shifted.mp4');
  writeFileSync(shifted, shiftTfdt(readFileSync(base), 1000));
  const after = await readerTimes(shifted);
  assert.ok(after && after.frames, 'no frame times after shifting every tfdt by 1000 s');
  assert.ok(Math.abs(after.frames.first - (before.frames.first + 1000)) < 0.05, `first ${after.frames.first}, expected ${before.frames.first + 1000}`);
  assert.ok(Math.abs(after.frames.last - (before.frames.last + 1000)) < 0.05, `last ${after.frames.last}, expected ${before.frames.last + 1000}`);
});

test('a late video says no frame starts inside the screened window', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'stillfield-tfdt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // The saved tail of a longer fragmented stream: a real 310 s clip made with ffmpeg, cut at box
  // borders so only the last 18 frames remain. Every remaining frame starts at or past 301 s,
  // beyond the 300 s the page screens. ffmpeg's own flags cannot make this shape (the mov muxer
  // writes timestamps starting at 0 whatever -output_ts_offset, -copyts or setpts say, measured on
  // the CI runner), but cutting a real stream at box borders can, and that is how such a file
  // happens in the wild.
  const full = writeNumberedClip(join(root, 'full.mp4'), 620, 'N*15000', 30000, [
    '-c:v', 'libx264', '-preset', 'veryfast', '-bf', '0', '-g', '1', '-x264-params', 'scenecut=0',
    '-pix_fmt', 'yuv420p', '-video_track_timescale', '30000', '-movflags', FLAGS,
  ]);
  const file = join(root, 'tail.mp4');
  writeFileSync(file, dropFirstFragments(readFileSync(full), 602));
  // The case must really take shape: the reader sees every remaining frame start at or past 301 s.
  const r = await readerTimes(file);
  assert.ok(r && r.frames && r.frames.first >= 300, `the case did not take shape: ${JSON.stringify(r)}`);
  // The page says so explicitly, and does not fall back to even sampling, which clamped every
  // sample to the same first frame and posted duplicates until the time limit.
  const f = await dropFile(file, undefined, undefined, 60000);
  assert.deepEqual(f.errors, [], f.errors);
  assert.equal(f.verdict, 'Warning', f.reasons);
  assert.match(f.reasons, /No frame starts within the first 300 s/, f.reasons);
  assert.doesNotMatch(f.reasons, /Only the first 300 s/, f.reasons);
});
