import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { OUT, runCli } from './helpers.ts';

for (const failure of ['stops early', 'reports damage']) {
  test(`--fix preserves an existing export if the second decode ${failure} with exit zero`, {
    skip: process.platform === 'win32' && 'needs a POSIX shell',
  }, () => {
    const input = join(OUT, 'second-decode.mp4');
    const output = join(OUT, 'second-decode.reduced.mp4');
    const made = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=s=64x64:r=10:d=3',
      '-c:v', 'libx264', input], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    writeFileSync(output, 'previous export');
    const wrapper = join(OUT, 'short-second-decode.sh');
    rmSync(wrapper + '.seen', { force: true });
    const action = failure === 'stops early' ? 'exec ffmpeg -t 1 "$@"' : 'echo "[h264 @ 0x123] corrupt frame" >&2';
    writeFileSync(wrapper, `#!/bin/sh
  case "$*" in
    *second-decode.mp4*showinfo*)
      if [ -f "$0.seen" ]; then ${action}; fi
      touch "$0.seen" ;;
  esac
  exec ffmpeg "$@"
  `, { mode: 0o755 });
    const run = runCli([input, '--display', 'native', '--fix', '--fix-out', output, '--json'], { FFMPEG_PATH: wrapper });
    assert.equal(run.code, 2, run.stdout.slice(-500) + run.stderr);
    assert.match(run.stderr, /stopped early|incomplete|frames|corrupt/i);
    assert.equal(readFileSync(output, 'utf8'), 'previous export');
  });
}
