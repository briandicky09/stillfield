// Compare the worker's shared input analysis with independent screening and filtering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FlashAnalyzer, ReducedFlashFilter } from '../src/core/index.ts';
import type { FromWorker, ToWorker } from '../web/src/protocol.ts';

test('the worker screens each input and filtered picture once and keeps the same results', async (t) => {
  const scope = {
    onmessage: null as null | ((event: { data: ToWorker }) => void),
    postMessage: (message: FromWorker) => { if (message.type === 'done') done = message; },
  };
  let done: Extract<FromWorker, { type: 'done' }> | undefined;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', { configurable: true, value: scope });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'self', descriptor);
    else delete (globalThis as { self?: unknown }).self;
  });
  await import('../web/src/worker.ts');
  const send = (data: ToWorker) => scope.onmessage!({ data });
  const push = t.mock.method(FlashAnalyzer.prototype, 'push');
  for (const areaRule of ['wcag', 'frame', 'understanding'] as const) {
    const opts = { width: 8, height: 4, displayWidth: 64, displayHeight: 32, format: 'rgba', fps: 8, areaRule } as const;
    const before = new FlashAnalyzer(opts), after = new FlashAnalyzer(opts);
    const filter = new ReducedFlashFilter(opts);
    const frames = Array.from({ length: 20 }, (_, i) => {
      const data = new Uint8Array(8 * 4 * 4);
      for (let p = 0; p < data.length; p += 4) data.set(i % 2 ? [255, 0, 0, 255] : [0, 0, 0, 255], p);
      const time = i / 8 + (i >= 12 ? 1.5 : 0);
      before.push(data, time);
      const fixed = filter.process(data, time);
      after.push(fixed, time);
      return { data, time, fixed };
    });
    push.mock.resetCalls();
    send({ type: 'start', ...opts, media: {} });
    for (const f of frames) send({ type: 'frame', data: f.data.buffer, t: f.time });
    send({ type: 'end' });
    assert.ok(done);
    assert.deepEqual(done.before, before.finish());
    const expected = after.finish();
    assert.deepEqual(done.after.timeline, expected.timeline);
    assert.deepEqual(done.after.reasons, expected.reasons);
    assert.deepEqual(done.stills.map((s) => [...s.after]), frames.map((f) => [...f.fixed]));
    assert.equal(push.mock.callCount(), 2 * frames.length);
  }
});
