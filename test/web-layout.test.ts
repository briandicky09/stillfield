// Responsive page layout checks in Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { OUT, writeClip } from './helpers.ts';
import { base, browser } from './web-page.ts';

test('rule figure labels do not overlap at narrow desktop widths', async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 900 } });
  await page.goto(`${base}/index.html`);
  const overlaps = async () => page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.rule-list dt, .rule-list dd')].map((el) => ({ text: el.textContent ?? '', r: el.getBoundingClientRect() }));
    const bad: string[] = [];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const x = Math.max(0, Math.min(boxes[i].r.right, boxes[j].r.right) - Math.max(boxes[i].r.left, boxes[j].r.left));
        const y = Math.max(0, Math.min(boxes[i].r.bottom, boxes[j].r.bottom) - Math.max(boxes[i].r.top, boxes[j].r.top));
        if (x * y > 1) bad.push(`${boxes[i].text} / ${boxes[j].text}`);
      }
    }
    return bad;
  });
  assert.deepEqual(await overlaps(), [], '1024 px');
  await page.setViewportSize({ width: 1181, height: 900 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.deepEqual(await overlaps(), [], '1181 px');
  await page.close();
});

test('a report keeps a long name, the worst windows table and charts inside their boxes', async () => {
  const gif = await writeClip('fail-full-4hz', '.gif');
  const longName = join(OUT, `${'verylongfilenamewithnospacesorseparators'.repeat(4)}.gif`);
  await copyFile(gif, longName);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${base}/index.html`);
  await page.setInputFiles('#file', longName);
  await page.waitForSelector('#report:not([hidden]), #error:not([hidden])', { timeout: 0 });
  const wide = await page.evaluate(() => {
    const wrap = document.querySelector<HTMLElement>('.table-wrap')!;
    const table = document.querySelector<HTMLTableElement>('#windows')!;
    const fixBox = document.querySelector<HTMLElement>('#fix-chart')!;
    const fixSvg = fixBox.querySelector('svg')!;
    return {
      tableFits: table.scrollWidth <= wrap.clientWidth + 2,
      filterHeightMatches: Math.abs(fixSvg.viewBox.baseVal.height - fixBox.clientHeight) <= 1,
    };
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.waitForFunction(() => {
    const svg = document.querySelector<HTMLElement>('#rate-chart')?.querySelector('svg');
    return svg ? svg.viewBox.baseVal.width <= 300 : false;
  }, undefined, { timeout: 0 });
  const narrow = await page.evaluate(() => {
    const media = document.querySelector<HTMLElement>('#media-line')!;
    const rateBox = document.querySelector<HTMLElement>('#rate-chart')!;
    const rateSvg = rateBox.querySelector('svg')!;
    return {
      pageContained: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      mediaContained: media.scrollWidth <= media.clientWidth + 1,
      chartWidthMatches: Math.abs(rateSvg.viewBox.baseVal.width - rateBox.clientWidth) <= 1,
    };
  });
  assert.deepEqual(
    { ...wide, ...narrow },
    { tableFits: true, filterHeightMatches: true, pageContained: true, mediaContained: true, chartWidthMatches: true },
  );
  await page.close();
});

test('the Stop control does not move when progress details arrive', async () => {
  const file = join(OUT, 'layout-running.mp4');
  if (!existsSync(file)) {
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=256x192:r=24', '-t', '8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
  await page.goto(`${base}/index.html`);
  await page.setInputFiles('#file', file);
  await page.waitForSelector('#busy:not([hidden])', { timeout: 0 });
  const first = await page.evaluate(() => ({ y: document.querySelector('#cancel')!.getBoundingClientRect().y, height: document.querySelector('#busy')!.getBoundingClientRect().height }));
  await page.waitForFunction(() => /frames/.test(document.querySelector('#busy-detail')?.textContent ?? ''), undefined, { timeout: 0 });
  const later = await page.evaluate(() => ({ y: document.querySelector('#cancel')!.getBoundingClientRect().y, height: document.querySelector('#busy')!.getBoundingClientRect().height }));
  assert.deepEqual(later, first);
  await page.click('#cancel').catch(() => undefined);
  await page.close();
});
