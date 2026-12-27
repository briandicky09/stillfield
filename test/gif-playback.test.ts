// The cached and replayed GIF playback paths produce the same pictures and decode state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import omggif from 'omggif';
import { GifDecoder, GifPlayback } from '../src/core/gif.ts';
import type { GifPlaybackMode } from '../src/core/gif.ts';

function makeGif(w: number, h: number, frames: { color: number; delay: number; disposal?: number; rect?: [number, number, number, number]; transparent?: boolean }[], loop: number | null = 0): Uint8Array {
  const buf = new Uint8Array(1 << 20);
  const g = new omggif.GifWriter(buf as unknown as number[], w, h, loop === null ? {} : { loop });
  const palette = [0x000000, 0xffffff, 0xff0000, 0x808080];
  for (const f of frames) {
    const [x, y, fw, fh] = f.rect ?? [0, 0, w, h];
    const px = new Array(fw * fh).fill(f.color);
    g.addFrame(x, y, fw, fh, px, { palette, delay: f.delay, disposal: f.disposal ?? 0, transparent: f.transparent ? f.color : undefined });
  }
  return buf.slice(0, g.end());
}

function fingerprint(bytes: Uint8Array, mode: GifPlaybackMode): string {
  const playback = new GifPlayback(new GifDecoder(bytes), mode);
  const state = { transparent: false, damagedFrames: 0 };
  const hash = createHash('sha256');
  for (let pass = 0; pass < 3; pass++) {
    for (const frame of playback.frames(state, { reuse: true })) hash.update(frame);
  }
  hash.update(JSON.stringify(state));
  return hash.digest('hex');
}

function cutImage(b: Uint8Array, n: number, keep: number): Uint8Array {
  const info = new omggif.GifReader(b as unknown as ConstructorParameters<typeof omggif.GifReader>[0]).frameInfo(n);
  const data = info.data_offset;
  return new Uint8Array(Buffer.concat([b.slice(0, data + 1), Buffer.from([keep]), b.slice(data + 2, data + 2 + keep), Buffer.from([0]), b.slice(data + info.data_length)]));
}

function disposal4(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  const control = [...out.keys()].filter((i) => out[i] === 0x21 && out[i + 1] === 0xf9)[1];
  out[control + 3] = 4 << 2;
  return out;
}

test('cache and replay produce identical passes on one GIF', () => {
  const cases = [
    makeGif(8, 8, [{ color: 0, delay: 5 }, { color: 1, delay: 7 }]),
    makeGif(8, 8, [
      { color: 1, delay: 10 },
      { color: 2, delay: 10, rect: [0, 0, 4, 4], disposal: 2 },
      { color: 3, delay: 1, rect: [4, 4, 4, 4], transparent: true },
    ]),
    makeGif(8, 8, [
      { color: 1, delay: 10 },
      { color: 0, delay: 10, disposal: 3 },
      { color: 2, delay: 0, rect: [2, 2, 4, 4], disposal: 3 },
    ]),
    disposal4(makeGif(4, 4, [{ color: 1, delay: 10 }, { color: 0, delay: 10, disposal: 3 }, { color: 1, delay: 10, rect: [0, 0, 1, 1] }])),
    cutImage(makeGif(16, 16, [{ color: 1, delay: 10 }, { color: 2, delay: 10 }]), 1, 4),
  ];
  for (const [i, bytes] of cases.entries()) {
    assert.equal(fingerprint(bytes, 'cache'), fingerprint(bytes, 'replay'), `case ${i}`);
  }
});

test('overlapping replay passes use independent buffers', () => {
  const bytes = makeGif(8, 8, [
    { color: 1, delay: 10 },
    { color: 0, delay: 10, disposal: 3 },
    { color: 2, delay: 10, rect: [2, 2, 4, 4], disposal: 3 },
  ]);
  const playback = new GifPlayback(new GifDecoder(bytes), 'replay');
  const a = playback.frames({ transparent: false, damagedFrames: 0 }, { reuse: true });
  const b = playback.frames({ transparent: false, damagedFrames: 0 }, { reuse: true });
  const firstA = a.next().value as Uint8Array;
  const firstB = b.next().value as Uint8Array;
  assert.notStrictEqual(firstA, firstB);
  const hashA = createHash('sha256').update(firstA);
  const hashB = createHash('sha256').update(firstB);
  while (true) {
    const nextA = a.next();
    const nextB = b.next();
    if (nextA.done || nextB.done) {
      assert.equal(nextA.done, nextB.done);
      break;
    }
    hashA.update(nextA.value);
    hashB.update(nextB.value);
  }
  assert.equal(hashA.digest('hex'), hashB.digest('hex'));
});

test('sequential replay passes share one workspace', () => {
  const bytes = makeGif(8, 8, [{ color: 1, delay: 10 }, { color: 0, delay: 10, disposal: 3 }]);
  const playback = new GifPlayback(new GifDecoder(bytes), 'replay');
  const firstPass = playback.frames({ transparent: false, damagedFrames: 0 }, { reuse: true });
  const first = firstPass.next().value as Uint8Array;
  while (!firstPass.next().done) {
    // Finish the pass; only sequential passes may share the workspace.
  }
  const secondPass = playback.frames({ transparent: false, damagedFrames: 0 }, { reuse: true });
  assert.strictEqual(secondPass.next().value, first);
});

test('the fixed byte budget chooses cache or replay once', () => {
  const small = new GifPlayback(new GifDecoder(makeGif(4, 4, [{ color: 0, delay: 5 }])));
  assert.equal(small.usesCache, true);
  const large = makeGif(1024, 1024, Array.from({ length: 65 }, (_, i) => ({ color: i % 2, delay: 10, rect: [0, 0, 1, 1] as [number, number, number, number] })));
  const replay = new GifPlayback(new GifDecoder(large));
  assert.equal(replay.usesCache, false);
});
