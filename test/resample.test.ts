// Exact 2 by 2 cells in video frames. Keep both Float32 rounding steps of the general box filter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GridResampler } from '../src/core/resample.ts';
import { FlashAnalyzer, SRGB_TO_LINEAR } from '../src/core/index.ts';

for (const format of ['rgb', 'rgba'] as const) {
  const stride = format === 'rgb' ? 3 : 4;
  test(`${format} cells are reusable only after all three linear channels match`, () => {
    const grid = new GridResampler(6, 4, 3, 2, format);
    const data = new Uint8Array(24 * stride);
    grid.run(data);
    assert.deepEqual(grid.unchanged, new Uint8Array(6));
    // Reuse and edit the same input buffer. The last pixel in a row pair belongs to its last cell.
    for (let channel = 0; channel < 3; channel++) {
      data[23 * stride + channel] = 1;
      grid.run(data);
      assert.deepEqual(grid.unchanged, Uint8Array.of(1, 1, 1, 1, 1, 0));
    }
    data[2 * stride + 1] = 1;
    grid.run(data);
    assert.deepEqual(grid.unchanged, Uint8Array.of(1, 0, 1, 1, 1, 1));
    grid.run(data);
    assert.deepEqual(grid.unchanged, new Uint8Array(6).fill(1));
  });

  test(`${format} averages match the horizontal then vertical Float32 sums`, () => {
    const grid = new GridResampler(38, 22, 19, 11, format);
    const data = Uint8Array.from({ length: 38 * 22 * stride }, (_, i) => (i * 73 + (i >> 3) * 37) & 255);
    grid.run(data);
    for (let i = 0; i < grid.L.length; i++) {
      const p = (Math.floor(i / 19) * 76 + (i % 19) * 2) * stride;
      const expected = [0, 1, 2].map((c) => {
        const row = (j: number) => Math.fround(SRGB_TO_LINEAR[data[j]] / 2 + SRGB_TO_LINEAR[data[j + stride]] / 2);
        return Math.fround(row(p + c) / 2 + row(p + c + 38 * stride) / 2);
      });
      assert.deepEqual([grid.R[i], grid.G[i], grid.B[i]], expected);
      assert.equal(grid.L[i], Math.fround(0.2126 * expected[0] + 0.7152 * expected[1] + 0.0722 * expected[2]));
    }
  });
}

test('unchanged colours still expire on time, including after a long hold', () => {
  const a = new FlashAnalyzer({ width: 2, height: 2, format: 'rgb', areaRule: 'frame' });
  const data = new Uint8Array(12);
  for (let i = 0; i <= 7; i++) {
    for (let p = 0; p < 12; p += 3) data[p] = i % 2 ? 255 : 0;
    a.push(data, i / 10);
  }
  for (const [time, count] of [[1.09, 7], [1.1, 6], [3, 0]]) {
    a.push(data, time);
    assert.equal(a.cellCounts().general[0], count);
    assert.equal(a.cellCounts().red[0], count);
  }
  data.fill(0);
  a.push(data, 3.1);
  assert.equal(a.cellCounts().red[0], 1);
  const report = a.finish();
  assert.equal(report.verdict, 'fail');
  assert.equal(report.general.failSeconds, 0.4);
  assert.equal(report.red.failSeconds, 0.4);
});

test('whole cells match a single pixel per cell at the rate, area and colour thresholds', () => {
  // Two encodings of the same picture. The smaller one uses the general resampler.
  const width = 176, height = 128;
  const opts = { displayWidth: width, displayHeight: height, format: 'rgb', fps: 24, media: { width, height } } as const;
  const black = [0, 0, 0];
  const grey = [127, 127, 127];
  const purple = [225, 0, 255];
  for (const [low, high] of [
    [black, [89, 89, 89]], [black, [90, 90, 90]], // luminance change around 0.1
    [black, [25, 0, 0]], [black, [26, 0, 0]], // black floor
    [purple, [255, 99, 99]], [purple, [255, 100, 100]], // saturation
    [purple, [255, 0, 120]], [grey, [255, 0, 120]], // chromaticity distance
  ]) {
    for (const cells of [5455, 5456, 5457]) { // 21,824 CSS px, plus or minus one cell
      const a = new FlashAnalyzer({ ...opts, width, height });
      const b = new FlashAnalyzer({ ...opts, width: width / 2, height: height / 2 });
      const full = new Uint8Array(width * height * 3);
      const small = new Uint8Array(full.length / 4);
      for (let f = 0; f < 24; f++) {
        if (f % 3 === 0) {
          const colour = f % 2 ? high : low;
          for (let i = 0; i < cells; i++) {
            const p = Math.floor(i / (width / 2)) * 2 * width + (i % (width / 2)) * 2;
            small.set(colour, i * 3);
            for (const j of [p, p + 1, p + width, p + width + 1]) full.set(colour, j * 3);
          }
        }
        a.push(full);
        b.push(small);
        assert.deepEqual(a.last, b.last);
        assert.deepEqual(a.cellCounts(), b.cellCounts());
      }
      assert.deepEqual(a.finish(2), b.finish(2));
    }
  }
});

test('a partial read cannot make a new flash look unchanged on retry', () => {
  const a = new FlashAnalyzer({ width: 4, height: 2, format: 'rgb', areaRule: 'frame' });
  const data = new Uint8Array(24);
  a.push(data);
  data.fill(255);
  // The first cell has already been averaged when the next one throws.
  const broken = Array.from(data);
  Object.defineProperty(broken, 6, { get() { throw new Error('read failed'); } });
  assert.throws(() => a.push(broken), /read failed/);
  a.push(data);
  assert.deepEqual(a.cellCounts().general, Uint8Array.of(1, 1));
  assert.equal(a.frames, 2);
});

test('a changed threshold applies to a repeated colour', () => {
  const a = new FlashAnalyzer({ width: 2, height: 2, format: 'rgb', areaRule: 'frame', darkLimit: 0 });
  const data = new Uint8Array(12);
  a.push(data);
  a.push(data.fill(255));
  assert.equal(a.cellCounts().general[0], 0);
  a.opts.darkLimit = 0.8;
  a.push(data);
  assert.equal(a.cellCounts().general[0], 1);
});

test('a changed black floor applies to a repeated red', () => {
  const a = new FlashAnalyzer({ width: 2, height: 2, format: 'rgb', areaRule: 'frame', redBlackFloor: 1 });
  const data = new Uint8Array(12);
  a.push(data);
  for (let p = 0; p < 12; p += 3) data[p] = 60;
  a.push(data);
  assert.equal(a.cellCounts().red[0], 0);
  a.opts.redBlackFloor = 0;
  a.push(data);
  assert.equal(a.cellCounts().red[0], 1);
});
