// The web page in Chromium: the two tests that screen many frames, in a file of their own so CI can run them beside the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { OUT } from './helpers.ts';
import { dropFile } from './web-page.ts';

/** A 60 fps video whose every frame alternates black and white (a 30 Hz full screen strobe), 3 s. */
function strobe60(rate = '60'): string {
  const f = join(OUT, `strobe-${rate.replace('/', '_')}fps.mp4`);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=black:s=320x240:r=${rate},geq=lum=if(mod(N\\,2)\\,235\\,16):cb=128:cr=128`, '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '10', f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return f;
}

test('a 60 fps frame alternating strobe is never a pass: it fails at the video own rate, and warns when sampled slower', async () => {
  for (const rate of ['60', '60000/1001']) {
    const f = strobe60(rate);
    const auto = await dropFile(f);
    assert.deepEqual(auto.errors, []);
    assert.equal(auto.verdict, 'Fail', `${rate}: ${auto.reasons}`);
    assert.equal(auto.played, false);
    const slow = await dropFile(f, '30');
    assert.notEqual(slow.verdict, 'Pass', `${rate}: ${slow.reasons}`);
    assert.match(slow.reasons, /frame rate/, `${rate}`);
  }
});

test('a video longer than the page screens says so as a warning, not a note', async () => {
  const long = join(OUT, 'long-1fps.mp4');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=160x120:r=2', '-t', '302', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', long], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const d = await dropFile(long, undefined, undefined, 300000);
  assert.equal(d.verdict, 'Warning', d.reasons);
  assert.match(d.reasons, /Only the first 300 s/);
  assert.doesNotMatch(d.reasons, /every frame was screened/);
});
