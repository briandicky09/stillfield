// The page warns when a frame was not read, and only then: not for rounded container timestamps.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, openAsBlob, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectFrameRate } from '../web/src/framerate.ts';
import { screen } from '../src/node/screen.ts';
import { dropFile } from './web-page.ts';
import { writeFastFlashClip, writeShortHoldClip, writeSteadyClip } from './vfr-media.ts';

function temporaryRoot(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'stillfield-rounding-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

async function measured(file: string) {
  const rate = await detectFrameRate(await openAsBlob(file));
  assert.ok(rate, 'the container frame rate was not read');
  return rate!;
}

function assertPlainPass(page: Awaited<ReturnType<typeof dropFile>>): void {
  assert.deepEqual(page.errors, []);
  assert.equal(page.played, false);
  assert.equal(page.verdict, 'Pass', page.reasons);
  assert.doesNotMatch(page.reasons, /not read|frames a second|frame rate could not/);
}

function assertMissedWarning(page: Awaited<ReturnType<typeof dropFile>>, missed: number, frames: number): void {
  assert.deepEqual(page.errors, []);
  assert.equal(page.played, false);
  assert.equal(page.verdict, 'Warning', page.reasons);
  assert.match(page.reasons, new RegExp(`${missed} of the video's ${frames} frames were not read`));
}

for (const [label, rate] of [
  ['23.976', '24000/1001'],
  ['24', '24'],
  ['25', '25'],
  ['29.97', '30000/1001'],
  ['30', '30'],
  ['50', '50'],
  ['59.94', '60000/1001'],
  ['60', '60'],
] as const) {
  test(`rounding: a steady ${label} fps WebM stays a plain pass`, async (t) => {
    const root = temporaryRoot(t);
    const file = writeSteadyClip(root, rate, 'webm');
    assert.equal((await measured(file)).container, 'webm');
    assertPlainPass(await dropFile(file));
  });
}

test('rounding: a steady 30 fps MP4 with timescale 1000 stays a plain pass', async (t) => {
  const root = temporaryRoot(t);
  const file = writeSteadyClip(root, '30', 'mp4');
  assert.equal((await measured(file)).container, 'mp4');
  // Check both the automatic rate and an explicit 30 fps selection. The latter makes the old comparison
  // independent of which rounded duration its median happened to choose.
  for (const fps of [undefined, '30']) assertPlainPass(await dropFile(file, fps));
});

for (const ext of ['mp4', 'webm'] as const) {
  const label = ext === 'mp4' ? 'MP4' : 'WebM';

  test(`every frame of a steady 120 fps ${label} is read, and half of them are not at 60`, async (t) => {
    const root = temporaryRoot(t);
    // One tick per frame in the MP4 is the coarsest clock that can hold this rate.
    const file = writeSteadyClip(root, '120', ext, ext === 'mp4' ? 120 : 1000);
    const rate = await measured(file);
    assert.equal(rate.container, ext);
    assert.ok(Math.abs(rate.fps - 120) < 0.02, `frame rate was ${rate.fps}`);
    assertPlainPass(await dropFile(file));
    assertMissedWarning(await dropFile(file, '60'), 15, 31);
  });

  test(`a real 120 fps flash fails in ${label}, and is never a pass at 60`, async (t) => {
    const root = temporaryRoot(t);
    const file = writeFastFlashClip(root, ext);
    const direct = await screen(file, { timeline: false, areaRule: 'frame', display: 'native' });
    assert.equal(direct.verdict, 'fail', JSON.stringify(direct.reasons));
    const auto = await dropFile(file);
    assert.deepEqual(auto.errors, []);
    assert.equal(auto.verdict, 'Fail', auto.reasons);
    const slow = await dropFile(file, '60');
    assert.equal(slow.played, false);
    assert.notEqual(slow.verdict, 'Pass', slow.reasons);
    assert.match(slow.reasons, /of the video's 240 frames were not read/);
  });

  test(`steady 16 ms holds are all read, and one of them is not at 60 in ${label}`, async (t) => {
    const root = temporaryRoot(t);
    const file = writeSteadyClip(root, '62.5', ext);
    assertPlainPass(await dropFile(file));
    assertMissedWarning(await dropFile(file, '60'), 1, 31);
  });

  test(`a 20 ms hold in a 30 fps ${label} that was read needs no warning`, async (t) => {
    const root = temporaryRoot(t);
    const file = writeShortHoldClip(root, ext);
    const { at } = (await measured(file)).frames!;
    assert.ok(at.some((time, i) => time - at[i - 1] < 0.021), 'no short hold');
    for (const fps of [undefined, '30']) assertPlainPass(await dropFile(file, fps));
  });
}
