// Public API as used by a JavaScript caller, with no TypeScript checks at runtime.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FlashAnalyzer, ReducedFlashFilter } from '../src/core/index.ts';

test('a rejected frame cannot turn an empty screen into a complete pass', () => {
  const a = new FlashAnalyzer({ width: 1, height: 1 });
  assert.throws(() => a.push([0, 0, 0]), /expected 4/);
  const report = a.finish();
  assert.equal(report.complete, false);
  assert.equal(report.media.frames, 0);
  assert.equal(report.verdict, 'warn');
  assert.ok(report.reasons.some((r) => r.code === 'no-frames'));
});

test('retrying a rejected frame keeps the original timestamp and filter state', () => {
  const a = new FlashAnalyzer({ width: 1, height: 1, areaRule: 'frame', fps: 10 });
  const filter = new ReducedFlashFilter({ width: 1, height: 1, format: 'rgba' });
  assert.throws(() => a.push([]), /expected 4/);
  assert.throws(() => filter.process(new Uint8Array()), /expected 4/);
  const clean = new ReducedFlashFilter({ width: 1, height: 1, format: 'rgba' });
  for (let i = 0; i < 8; i++) {
    const frame = new Uint8Array([255, 255, 255, 255]);
    if (i % 2) frame.fill(0, 0, 3);
    a.push(frame);
    assert.deepEqual(filter.process(frame), clean.process(frame));
  }
  const report = a.finish();
  assert.equal(report.media.frames, 8);
  assert.deepEqual(report.timeline?.t, [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]);
  assert.equal(report.verdict, 'fail');
});
