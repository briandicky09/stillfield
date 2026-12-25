import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { screen, probe } from '../src/node/index.ts';
import { OUT } from './helpers.ts';

test('a length limit cannot turn a live Matroska recording with a flashing tail into a complete pass', async () => {
  const file = join(OUT, 'no-duration.mkv');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i',
    "color=black:s=160x160:r=20:d=3,drawbox=c=white:t=fill:enable='gte(t,2)*mod(n,2)'",
    '-c:v', 'libx264', '-live', '1', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(probe(file).videoDuration, null);
  const display = 'native';
  const full = await screen(file, { display, maxSeconds: 4 });
  assert.equal(full.complete, true);
  assert.equal(full.wcag231, 'fail');
  const part = await screen(file, { display, maxSeconds: 2 });
  assert.equal(part.media.frames, 40);
  assert.equal(part.wcag231, 'pass');
  assert.equal(part.complete, false);
  assert.ok(part.reasons.some((reason) => reason.code === 'incomplete' && /length limit/.test(reason.message)));
});
