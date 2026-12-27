// Rounded container timestamps must not make a steady video look as though it has a short hold.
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
  assert.doesNotMatch(page.reasons, /frame holds vary|frames a second|frame rate could not/);
}

function assertFastWarning(page: Awaited<ReturnType<typeof dropFile>>): void {
  assert.deepEqual(page.errors, []);
  assert.equal(page.played, false);
  assert.equal(page.verdict, 'Warning', page.reasons);
  assert.match(page.reasons, /frames a second/);
  assert.doesNotMatch(page.reasons, /frame holds vary/);
}

function assertShortHoldWarning(page: Awaited<ReturnType<typeof dropFile>>, allowFastRate = false): void {
  assert.deepEqual(page.errors, []);
  assert.equal(page.played, false);
  assert.equal(page.verdict, 'Warning', page.reasons);
  // A coarse MP4 can also cross the release fast-rate threshold because its median hold is rounded.
  assert.match(page.reasons, allowFastRate ? /frame holds vary|frames a second/ : /frame holds vary/);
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

  test(`rounding: a steady 120 fps ${label} sampled at 60 warns`, async (t) => {
    const root = temporaryRoot(t);
    // One tick per frame in the MP4 makes the old time-domain allowance hide the rate exactly.
    const file = writeSteadyClip(root, '120', ext, ext === 'mp4' ? 120 : 1000);
    const rate = await measured(file);
    assert.equal(rate.container, ext);
    assert.ok(Math.abs(rate.fps - 120) < 0.02, `frame rate was ${rate.fps}`);
    assert.ok(rate.shortest <= 1 / 120 + 0.000001, `shortest hold was ${rate.shortest}`);
    for (const fps of [undefined, '60']) assertFastWarning(await dropFile(file, fps));
  });

  test(`rounding: a real 120 fps flash fails directly and warns at 60 in ${label}`, async (t) => {
    const root = temporaryRoot(t);
    const file = writeFastFlashClip(root, ext);
    const direct = await screen(file, { timeline: false, areaRule: 'frame', display: 'native' });
    assert.equal(direct.verdict, 'fail', JSON.stringify(direct.reasons));
    const page = await dropFile(file, '60');
    assert.deepEqual(page.errors, []);
    assert.equal(page.played, false);
    assert.notEqual(page.verdict, 'Pass', page.reasons);
    assert.match(page.reasons, /frames a second/);
  });

  test(`rounding: steady 16 ms holds at 62.5 fps sampled at 60 warn in ${label}`, async (t) => {
    const root = temporaryRoot(t);
    const file = writeSteadyClip(root, '62.5', ext);
    const rate = await measured(file);
    assert.equal(rate.container, ext);
    assert.ok(Math.abs(rate.shortest - 0.016) < 0.000001, `shortest hold was ${rate.shortest}`);
    assertFastWarning(await dropFile(file, '60'));
  });

  test(`rounding: a real 20 ms hold in a 30 fps ${label} still warns`, async (t) => {
    const root = temporaryRoot(t);
    const file = writeShortHoldClip(root, ext);
    const rate = await measured(file);
    assert.equal(rate.container, ext);
    assert.ok(rate.shortest <= 0.020001, `shortest hold was ${rate.shortest}`);
    assertShortHoldWarning(await dropFile(file, '30'), ext === 'mp4');
  });
}
