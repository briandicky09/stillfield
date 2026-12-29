// CI runs the tests in parts (run-shard.ts): together the parts must hold every test file once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { shardOf } from './run-shard.ts';

const files = readdirSync(import.meta.dirname).filter((f) => f.endsWith('.test.ts'));

test('every test file is in exactly one part, whatever the order they are listed in', () => {
  for (const count of [1, 2, 6, 7, 40]) {
    const all = Array.from({ length: count }, (_, i) => shardOf(i % 2 ? [...files].reverse() : files, i + 1, count)).flat();
    assert.deepEqual(all.sort(), [...files].sort(), `${count} parts`);
  }
});

test('a part that cannot be right is refused, never a green run of nothing', () => {
  for (const arg of ['', '0/6', '7/6', '2', 'a/b', `${files.length + 1}/${files.length + 1}`]) {
    const r = spawnSync(process.execPath, [join(import.meta.dirname, 'run-shard.ts'), arg], { encoding: 'utf8' });
    assert.equal(r.status, 2, `"${arg}": ${r.stdout}${r.stderr}`);
  }
});
