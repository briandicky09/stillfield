// Helpers for the web page mode tests (url.test.ts and url-images.test.ts). The pages are written here at test time.
import { existsSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { join } from 'node:path';
import { OUT, runCli } from './helpers.ts';

export const page = (name: string, body: string, style = '') => {
  const f = join(OUT, `${name}.html`);
  writeFileSync(f, `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#000}${style}</style></head><body>${body}</body></html>`);
  return f;
};

export const css = (period: number) =>
  `#f{position:fixed;inset:0;animation:fl ${period}s steps(1,end) infinite}@keyframes fl{0%{background:#000}50%{background:#fff}}`;

export const run = (file: string, extra: string[] = []) => {
  const r = runCli([file, '--json', '--duration', '3', '--settle', '0.2', '--fps', '30', ...extra]);
  // When a page cannot be read, the list is empty and only stderr says why.
  if (!r.stdout || r.stdout.trim() === '[]') throw new Error(r.stderr);
  return JSON.parse(r.stdout);
};

export const stillPng = () => {
  const still = join(OUT, 'still.png');
  if (!existsSync(still)) {
    const png = new PNG({ width: 8, height: 8 });
    png.data.fill(255);
    writeFileSync(still, PNG.sync.write(png));
  }
  return still;
};
export type Rep = { verdict: string; complete: boolean; wcag231: string; reasons: { code: string; message: string }[] };
export const msgs = (r: Rep) => r.reasons.map((x) => `${x.code}: ${x.message}`).join(' | ');
export const short = (file: string, extra: string[] = []) => run(file, ['--duration', '1.5', ...extra]) as Rep;
