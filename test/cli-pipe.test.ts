import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { CLI, OUT } from './helpers.ts';
import { stillPng } from './url-page.ts';

test('a slow pipe receives the entire batch JSON report', async () => {
  stillPng();
  const files = Array(400).fill('still.png');
  const child = spawn(process.execPath, [CLI, '--json', ...files], { cwd: OUT });
  const closed = once(child, 'close');
  // Leave the pipe full briefly, like a downstream tool busy starting up.
  await once(child.stdout, 'readable');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
  let data = '';
  for await (const chunk of child.stdout) data += chunk;
  assert.equal((await closed)[0], 0);
  assert.ok(data.startsWith('['));
  assert.ok(data.trimEnd().endsWith(']'), `truncated after ${data.length} characters`);
  assert.equal(JSON.parse(data).length, files.length);
});
