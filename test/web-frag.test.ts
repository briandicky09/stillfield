// Guard tests for fragmented MP4 in Chromium, kept small so the shards stay fast. The measurements
// behind them (how many different frames the page looks at, against today's code on the same files)
// are in the report of this change; these two clips pin the result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { numberedClip, packetCount, readNumbers } from './frag-media.ts';

test('a fragmented 30 fps clip with B-frames names every frame it does not look at', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'stillfield-frag-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // 2 s at 30 fps, B-frames, a keyframe every 30 frames, written with fragments.
  const file = numberedClip(join(root, 'clip.mp4'), 60, 30, { bf: 2, g: 30, movflags: 'frag_keyframe+empty_moov+default_base_moof' });
  const total = packetCount(file);
  const r = await readNumbers(file);
  assert.equal(r.error, '', 'the page errored on the file');
  const seen = new Set(r.numbers);
  const missed = total - seen.size;
  // Most frames are reached; B-frames next to keyframes can be unreachable by seeking, and every
  // one of them must be named in a warning, never silently skipped.
  assert.ok(seen.size > total / 2, `only ${seen.size} of ${total} frames looked at`);
  if (missed) assert.match(r.reasons, /frames were not read|could not be checked/, 'missed frames without a warning');
  assert.doesNotMatch(r.reasons, /frame rate could not be read/);
});

test('a fragmented 60 fps clip without B-frames looks at every frame, with no frame rate warning', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'stillfield-frag-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // 2 s at 60 fps, no B-frames, written with fragments.
  const file = numberedClip(join(root, 'clip.mp4'), 120, 60, { bf: 0, g: 60, movflags: 'frag_keyframe+empty_moov+default_base_moof' });
  const total = packetCount(file);
  const r = await readNumbers(file);
  assert.equal(r.error, '', 'the page errored on the file');
  assert.equal(new Set(r.numbers).size, total, `only ${new Set(r.numbers).size} of ${total} frames looked at`);
  assert.doesNotMatch(r.reasons, /frame rate could not be read|were not read|could not be checked|sampled at/i);
});
