// Runs one part of the tests: `node test/run-shard.ts 2/6` runs the second of six parts. CI starts all parts at
// the same time on machines of their own. `npm test` runs everything here, one file after the other.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Seconds a file took on a GitHub runner (25 December 2026). Only a hint: a wrong number costs time, never a test. */
const SECONDS: Readonly<Record<string, number>> = {
  'cli.test.ts': 78,
  'web-long.test.ts': 73,
  'web.test.ts': 70,
  'coverage.test.ts': 66,
  'url-images.test.ts': 66,
  'regressions-node.test.ts': 56,
  'url.test.ts': 55,
  'analyzer.test.ts': 50,
  'action.test.ts': 30,
  'picture.test.ts': 17,
  'gif.test.ts': 13,
  'mcp.test.ts': 7,
};

/** What a file that is not listed counts for. */
const OTHER = 2;

/** The files of part `index` (from 1) out of `count`. Every file goes to exactly one part. */
export function shardOf(files: readonly string[], index: number, count: number): string[] {
  const cost = (file: string): number => SECONDS[file] ?? OTHER;
  const parts = Array.from({ length: count }, () => ({ seconds: 0, files: [] as string[] }));
  // Longest first, each to the part with the least to do. The name breaks ties, so all machines agree.
  for (const file of [...files].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1))) {
    const next = parts.reduce((least, part) => (part.seconds < least.seconds ? part : least));
    next.files.push(file);
    next.seconds += cost(file);
  }
  return parts[index - 1].files;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [index, count] = (/^(\d+)\/(\d+)$/.exec(process.argv[2] ?? '') ?? []).slice(1).map(Number);
  if (!index || !count || index > count) {
    console.error('usage: node test/run-shard.ts <part>/<parts>, for example 2/6');
    process.exit(2);
  }
  const files = shardOf(readdirSync(import.meta.dirname).filter((f) => f.endsWith('.test.ts')), index, count);
  if (!files.length) {
    console.error(`part ${index} of ${count} has no test file: use fewer parts`);
    process.exit(2);
  }
  console.log(`part ${index} of ${count}: ${files.join(', ')}`);
  const paths = files.map((f) => relative(process.cwd(), join(import.meta.dirname, f)));
  const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=spec', ...paths], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
