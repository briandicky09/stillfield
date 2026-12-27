// Rounded container timestamps must not make a steady video look as though it has a short hold.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, openAsBlob, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectFrameRate } from '../web/src/framerate.ts';
import { dropFile } from './web-page.ts';
import { writeShortHoldWebm, writeSteadyClip } from './vfr-media.ts';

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

for (const [label, rate] of [['23.976', '24000/1001'], ['24', '24'], ['30', '30'], ['60', '60']] as const) {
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

test('rounding: a real 20 ms hold in a 30 fps WebM still warns', async (t) => {
  const root = temporaryRoot(t);
  const file = writeShortHoldWebm(root);
  const rate = await measured(file);
  assert.equal(rate.container, 'webm');
  assert.ok(rate.shortest <= 0.020001, `shortest hold was ${rate.shortest}`);
  const page = await dropFile(file, '30');
  assert.deepEqual(page.errors, []);
  assert.equal(page.played, false);
  assert.equal(page.verdict, 'Warning', page.reasons);
  assert.match(page.reasons, /frame holds vary/);
});
