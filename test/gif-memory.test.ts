// Above the cache budget, GIF screening does not retain every decoded RGBA picture or allocate a disposal copy per frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import omggif from 'omggif';
import { GifDecoder, GifPlayback } from '../src/core/gif.ts';
import { OUT } from './helpers.ts';

function solidGif(path: string, frames: number, disposal: number): void {
  const width = 1024;
  const height = 1024;
  const buf = new Uint8Array(1 << 20);
  const writer = new omggif.GifWriter(buf as unknown as number[], width, height, { loop: 0 });
  const black = new Array(width * height).fill(0);
  const white = new Array(width * height).fill(1);
  for (let i = 0; i < frames; i++) {
    writer.addFrame(0, 0, width, height, i % 2 ? white : black, { palette: [0x000000, 0xffffff], delay: 10, disposal });
  }
  writeFileSync(path, buf.slice(0, writer.end()));
}

function screenInChild(file: string): { maxRSS: number; frames: number; verdict: string } {
  const child = join(import.meta.dirname, 'gif-memory-child.ts');
  const r = spawnSync(process.execPath, [child, file], { encoding: 'utf8', maxBuffer: 4 << 20, timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('screening a large GIF does not retain every decoded picture or disposal copies', () => {
  const still = join(OUT, 'memory-still.gif');
  const flashing = join(OUT, 'memory-long.gif');
  solidGif(still, 1, 0);
  solidGif(flashing, 65, 3);
  assert.equal(new GifPlayback(new GifDecoder(readFileSync(flashing))).usesCache, false);
  const before = screenInChild(still);
  const after = screenInChild(flashing);
  assert.equal(after.frames, 130);
  // 65 decoded 1024 x 1024 RGBA pictures are 260 MiB, just over the cache budget. Streaming them needs only a small
  // number of picture-sized buffers, plus garbage awaiting collection. The still file measures the same process, picture size and analyzer state.
  // Compressed bytes, frame metadata and analyzer time arrays can still grow with the number of pictures.
  assert.ok(after.maxRSS - before.maxRSS < 32 * 1024, `peak memory grew by ${after.maxRSS - before.maxRSS} KiB`);
});
