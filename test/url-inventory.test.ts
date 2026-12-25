import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import { openUrl } from '../src/node/url.ts';

test('a frame present only during the middle screenshot is reported', async (t) => {
  // Run the actual inventory and stepping callbacks against three page states.
  const frames = { length: 0 };
  const window = { frames, __fcRoots: () => [], __fcClosedMade: () => 0 };
  let step = 0;
  const page = {
    addInitScript() {}, on() {}, goto() {}, url: () => 'https://example.org/',
    clock: {
      install() {}, pauseAt() {},
      runFor() { frames.length = step++ === 1 ? 1 : 0; },
    },
    evaluate: (fn: Function, arg: unknown) => fn(arg),
    screenshot: () => PNG.sync.write(new PNG({ width: 2, height: 2 })),
  };
  const context = {
    newPage: () => page,
    newCDPSession: () => ({ send: () => ({ root: {} }), detach() {} }),
  };
  t.mock.method(chromium, 'launch', async () => ({ newContext: () => context, close() {} }));
  Object.assign(globalThis, { window });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  const src = await openUrl(page.url(), { duration: 1, fps: 3, display: { width: 2, height: 2 } });
  const counts = [];
  for await (const _ of src.frames) counts.push(frames.length);
  assert.deepEqual(counts, [0, 1, 0]);
  assert.ok(src.reasons?.some((x) => x.code === 'uncontrolled-content' && /iframe/.test(x.message)));
});
