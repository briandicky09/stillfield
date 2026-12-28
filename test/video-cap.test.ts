import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { screen, probe } from '../src/node/index.ts';
import { OUT, runCli, writeClip, writePngFolder } from './helpers.ts';
import { page } from './url-page.ts';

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

test('--max-seconds on a GIF says the limit applies to videos only, in text, JSON and SARIF', async () => {
  const file = await writeClip('pass-full-2hz', '.gif');
  const args = [file, '--display', 'native', '--max-seconds', '1'];

  // JSON: the info reason is present and the verdict is unchanged
  const capped = runCli([...args, '--json']);
  assert.equal(capped.code, 0, capped.stderr);
  const report = JSON.parse(capped.stdout);
  assert.equal(report.complete, true);
  const reason = report.reasons.find((r: { code: string }) => r.code === 'limit-not-applied');
  assert.ok(reason, 'expected a limit-not-applied reason in JSON');
  assert.equal(reason.level, 'info');
  assert.match(reason.message, /applies to videos only and was not used/);
  assert.doesNotMatch(reason.message, /whole file was screened/);

  // The verdict is the same as without the limit
  const uncapped = runCli([file, '--display', 'native', '--json']);
  assert.equal(JSON.parse(uncapped.stdout).verdict, report.verdict);
  assert.equal(JSON.parse(uncapped.stdout).wcag231, report.wcag231);

  // Text: the reason appears in the output
  const text = runCli(args);
  assert.match(text.stdout, /applies to videos only and was not used/);
  assert.doesNotMatch(text.stdout, /whole file was screened/);

  // SARIF: the reason appears as a result
  const sarifFile = join(OUT, 'gif-cap.sarif');
  const sarif = runCli([...args, '--sarif', sarifFile, '--json']);
  assert.equal(sarif.code, 0, sarif.stderr);
  const sarifJson = JSON.parse(readFileSync(sarifFile, 'utf8'));
  const ruleIds = sarifJson.runs[0].results.map((r: { ruleId: string }) => r.ruleId);
  assert.ok(ruleIds.includes('limit-not-applied'), 'expected limit-not-applied in SARIF results');
});

test('--max-seconds on a PNG sequence says the limit applies to videos only', async () => {
  const dir = writePngFolder('pass-full-2hz');
  const args = [dir, '--display', 'native', '--max-seconds', '1', '--json'];
  const capped = runCli(args);
  assert.equal(capped.code, 0, capped.stderr);
  const report = JSON.parse(capped.stdout);
  assert.equal(report.complete, true);
  const reason = report.reasons.find((r: { code: string }) => r.code === 'limit-not-applied');
  assert.ok(reason, 'expected a limit-not-applied reason for PNG sequence');
  assert.equal(reason.level, 'info');
  assert.match(reason.message, /applies to videos only and was not used/);
  assert.doesNotMatch(reason.message, /whole file was screened/);

  // The verdict is the same as without the limit
  const uncapped = runCli([dir, '--display', 'native', '--json']);
  assert.equal(JSON.parse(uncapped.stdout).verdict, report.verdict);
});

test('--max-seconds on a truncated GIF does not claim a complete screening', async () => {
  // Create a truncated GIF by cutting off the trailer byte
  const full = await writeClip('pass-full-2hz', '.gif');
  const gif = readFileSync(full);
  const truncated = join(OUT, 'truncated-pass.gif');
  writeFileSync(truncated, gif.subarray(0, gif.length - 1));

  const args = [truncated, '--display', 'native', '--max-seconds', '1'];

  // With --max-seconds: the limit-not-applied reason must not claim the whole file was screened
  const capped = runCli([...args, '--json']);
  const cappedReport = JSON.parse(capped.stdout);
  const limitReason = cappedReport.reasons.find((r: { code: string }) => r.code === 'limit-not-applied');
  assert.ok(limitReason, 'expected a limit-not-applied reason');
  assert.doesNotMatch(limitReason.message, /whole file was screened/);
  assert.match(limitReason.message, /applies to videos only and was not used/);

  // The incomplete reason must be present (the GIF is truncated)
  const incompleteReason = cappedReport.reasons.find((r: { code: string }) => r.code === 'incomplete');
  assert.ok(incompleteReason, 'expected an incomplete reason for truncated GIF');

  // Text output must not claim a complete screening either
  const text = runCli(args);
  assert.doesNotMatch(text.stdout, /whole file was screened/);

  // The verdict and exit code must be the same as without --max-seconds
  const uncapped = runCli([truncated, '--display', 'native', '--json']);
  const uncappedReport = JSON.parse(uncapped.stdout);
  assert.equal(capped.code, uncapped.code, 'exit code must be the same with and without --max-seconds');
  assert.equal(cappedReport.verdict, uncappedReport.verdict, 'verdict must be the same');
  assert.equal(cappedReport.wcag231, uncappedReport.wcag231, 'wcag231 must be the same');
  assert.equal(cappedReport.complete, uncappedReport.complete, 'complete must be the same');
});

test('--max-seconds on a web page says the limit applies to videos only', () => {
  const file = page('max-seconds-url', '<div style="position:fixed;inset:0;background:#000"></div>');
  const base = [file, '--duration', '1', '--settle', '0.2', '--fps', '30'];

  // JSON: the info reason is present and the verdict is unchanged
  const capped = runCli([...base, '--max-seconds', '5', '--json']);
  assert.equal(capped.code, 0, capped.stderr);
  const report = JSON.parse(capped.stdout);
  assert.equal(report.media.kind, 'url');
  const reason = report.reasons.find((r: { code: string }) => r.code === 'limit-not-applied');
  assert.ok(reason, 'expected a limit-not-applied reason for a web page');
  assert.equal(reason.level, 'info');
  assert.match(reason.message, /applies to videos only and was not used/);
  assert.match(reason.message, /--duration/);

  // The verdict is the same as without the limit
  const uncapped = runCli([...base, '--json']);
  assert.equal(uncapped.code, 0, uncapped.stderr);
  assert.equal(JSON.parse(uncapped.stdout).verdict, report.verdict);
  assert.equal(JSON.parse(uncapped.stdout).wcag231, report.wcag231);

  // Text: the reason appears in the output
  const text = runCli([...base, '--max-seconds', '5']);
  assert.match(text.stdout, /applies to videos only and was not used/);
});
