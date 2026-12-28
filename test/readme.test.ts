import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('README build and link commands parse in Windows PowerShell 5.1', {
  skip: process.platform !== 'win32' && 'needs Windows PowerShell',
}, () => {
  const install = /```sh\r?\n([\s\S]*?)```/.exec(readme);
  assert.ok(install, 'the install shell block is missing');
  const commands = install[1].split(/\r?\n/).map((line) => line.trim())
    .filter((line) => /^npm (?:run build|link)\b/.test(line));
  assert.equal(commands.length, 2, 'build and link must be separate commands');
  for (const command of commands) {
    const parsed = spawnSync('powershell.exe', [
      '-NoProfile', '-Command', '[scriptblock]::Create([Console]::In.ReadToEnd()) | Out-Null',
    ], { input: command, encoding: 'utf8' });
    assert.equal(parsed.status, 0, `${command}\n${parsed.stdout}${parsed.stderr}`);
  }
});

test('README names the Windows alternatives for wildcards and JSON redirection', () => {
  assert.match(readme, /In Windows PowerShell and cmd, name each media file/);
  assert.match(readme, /Windows PowerShell 5\.1, use `--out report\.json`/);
});
