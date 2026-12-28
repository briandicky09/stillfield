import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { screen, probe } from '../src/node/index.ts';
import { OUT, runCli } from './helpers.ts';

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

  const capped = runCli([file, '--display', display, '--json', '--max-seconds', '2']);
  assert.equal(capped.code, 2, capped.stderr);
  const report = JSON.parse(capped.stdout);
  assert.equal(report.media.frames, 40);
  assert.equal(report.complete, false);
  assert.ok(report.reasons.some((reason: { code: string; message: string }) => reason.code === 'incomplete' && /length limit/.test(reason.message)));

  const uncapped = runCli([file, '--display', display, '--json']);
  const longer = runCli([file, '--display', display, '--json', '--max-seconds', '4']);
  assert.equal(uncapped.code, 1, uncapped.stderr);
  assert.equal(longer.code, 1, longer.stderr);
  assert.deepEqual(JSON.parse(longer.stdout), JSON.parse(uncapped.stdout));

  const failure = runCli([file, '--display', display, '--json', '--max-seconds', '2.8']);
  assert.equal(failure.code, 1, failure.stderr);
  assert.equal(JSON.parse(failure.stdout).wcag231, 'fail');
  assert.equal(JSON.parse(failure.stdout).complete, false);
});

test('a video shorter than the CLI limit still gets a complete pass', () => {
  const file = join(OUT, 'short-steady.mp4');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i',
    'color=black:s=160x160:r=20:d=1', '-c:v', 'libx264', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const args = [file, '--display', 'native', '--json'];
  const uncapped = runCli(args);
  const capped = runCli([...args, '--max-seconds', '2']);
  assert.equal(uncapped.code, 0, uncapped.stderr);
  assert.equal(capped.code, 0, capped.stderr);
  assert.equal(JSON.parse(capped.stdout).complete, true);
  assert.deepEqual(JSON.parse(capped.stdout), JSON.parse(uncapped.stdout));
});

test('the CLI rejects invalid length limits', () => {
  for (const value of ['0', '-1', 'text', 'Infinity']) {
    const result = runCli(['unused.mp4', `--max-seconds=${value}`]);
    assert.equal(result.code, 2, result.stderr);
    assert.match(result.stderr, /--max-seconds must be a positive number/);
  }
});

test('the CLI rejects a length limit with --fix before reading the input', () => {
  const result = runCli(['unused.mp4', '--fix', '--max-seconds', '2']);
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, /--max-seconds cannot be used with --fix/);
});
