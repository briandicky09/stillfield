// GIF screening memory stays independent of the number of decoded pictures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import omggif from 'omggif';
import { OUT } from './helpers.ts';

function solidGif(path: string, frames: number): void {
  const width = 256;
  const height = 192;
  const buf = new Uint8Array(1 << 20);
  const writer = new omggif.GifWriter(buf as unknown as number[], width, height, { loop: 0 });
  const black = new Array(width * height).fill(0);
  const white = new Array(width * height).fill(1);
  for (let i = 0; i < frames; i++) {
    writer.addFrame(0, 0, width, height, i % 2 ? white : black, { palette: [0x000000, 0xffffff], delay: 10 });
  }
  writeFileSync(path, buf.slice(0, writer.end()));
}

function screenInChild(file: string): { maxRSS: number; frames: number; verdict: string } {
  const child = join(import.meta.dirname, 'gif-memory-child.ts');
  const r = spawnSync(process.execPath, [child, file], { encoding: 'utf8', maxBuffer: 4 << 20, timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('screening a long GIF does not keep its decoded pictures in memory', () => {
  const still = join(OUT, 'memory-still.gif');
  const flashing = join(OUT, 'memory-long.gif');
  solidGif(still, 1);
  solidGif(flashing, 120);
  const before = screenInChild(still);
  const after = screenInChild(flashing);
  assert.equal(after.frames, 240);
  // 120 decoded 256 x 192 RGBA pictures are 22.5 MiB before object overhead. Screening them streaming needs only
  // the picture being decoded and the analyzer state. The still file measures the same process and picture size.
  assert.ok(after.maxRSS - before.maxRSS < 16 * 1024, `peak memory grew by ${after.maxRSS - before.maxRSS} KiB`);
});
