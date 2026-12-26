import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import omggif from 'omggif';
import { decodeGif } from '../src/core/gif.ts';
import { OUT, runCli } from './helpers.ts';

for (const delays of [[10, 15, 10, 25], [300, 350], [2, 3, 4, 1, 0, 15]]) {
  test(`--fix keeps each GIF frame and its playback delay (${delays.join(', ')} cs)`, () => {
    const input = join(OUT, `timing-${delays[0]}.gif`);
    const out = join(OUT, `timing-${delays[0]}.reduced.gif`);
    const bytes = new Uint8Array(4096);
    const gif = new omggif.GifWriter(bytes as unknown as number[], 16, 16, { loop: 2 });
    for (const [i, delay] of delays.entries()) {
      gif.addFrame(0, 0, 16, 16, new Array(256).fill(i % 2), { palette: [0, 0xffffff], delay });
    }
    writeFileSync(input, bytes.slice(0, gif.end()));
    const r = runCli([input, '--fix', '--fix-out', out, '--json']);
    assert.equal(r.code, 0, r.stderr);
    const result = decodeGif(new Uint8Array(readFileSync(out)));
    assert.equal(result.loopCount, 2);
    assert.deepEqual(result.delays, delays.map((cs) => cs < 2 ? 0.1 : cs / 100));
  });
}
