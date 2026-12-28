// A variable-rate file is screened frame by frame in the browser, as the command line does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { screen } from '../src/node/screen.ts';
import { dropFile } from './web-page.ts';
import { writeLongFreezeClip, writeVariableRateClip } from './vfr-media.ts';

test('a variable-rate flash fails in Chromium', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'stillfield-vfr-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = writeVariableRateClip(root);
  const direct = await screen(file, { timeline: false, areaRule: 'frame', display: 'native' });
  assert.equal(direct.verdict, 'fail', JSON.stringify(direct.reasons));
  const page = await dropFile(file);
  assert.deepEqual(page.errors, []);
  assert.equal(page.played, false);
  assert.equal(page.verdict, 'Fail', page.reasons);
  assert.doesNotMatch(page.reasons, /not read|frames a second/);
});

test('a 30 fps long freeze stays a plain pass in Chromium', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'stillfield-freeze-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = writeLongFreezeClip(root);
  const direct = await screen(file, { timeline: false, areaRule: 'frame', display: 'native' });
  assert.equal(direct.verdict, 'pass', JSON.stringify(direct.reasons));
  const page = await dropFile(file);
  assert.deepEqual(page.errors, []);
  assert.equal(page.verdict, 'Pass', page.reasons);
  assert.doesNotMatch(page.reasons, /not read|frames a second|frame rate could not/);
});
