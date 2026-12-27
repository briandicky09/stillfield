// A variable-rate file that fails when every frame is read must not pass through browser seeking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { screen } from '../src/node/screen.ts';
import { dropFile } from './web-page.ts';
import { writeVariableRateClip } from './vfr-media.ts';

test('a variable-rate flash is not a plain pass in Chromium', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'stillfield-vfr-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = writeVariableRateClip(root);
  const direct = await screen(file, { timeline: false, areaRule: 'frame', display: 'native' });
  assert.equal(direct.verdict, 'fail', JSON.stringify(direct.reasons));
  const page = await dropFile(file);
  assert.deepEqual(page.errors, []);
  assert.equal(page.played, false);
  assert.notEqual(page.verdict, 'Pass', page.reasons);
  assert.match(page.reasons, /frame holds vary/);
});
