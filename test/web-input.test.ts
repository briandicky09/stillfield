// Drive the page's file input and the real worker handler in Node, stopping before canvas rendering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import omggif from 'omggif';
import type { FromWorker, ToWorker } from '../web/src/protocol.ts';

const file = Object.assign(new EventTarget(), { files: [] as File[] });
const cancel = new EventTarget();
const element = Object.assign(new EventTarget(), {
  querySelectorAll: () => [], setAttribute() {}, style: {},
  parentElement: { querySelector: () => ({ setAttribute() {} }) },
});
const scope = {
  onmessage: null as null | ((event: { data: ToWorker }) => void),
  postMessage(message: FromWorker) {
    if (message.type === 'done') result.resolve(message);
    if (message.type === 'error') result.reject(new Error(message.message));
  },
};
let result = Promise.withResolvers<Extract<FromWorker, { type: 'done' }>>();
Object.assign(globalThis, {
  self: scope, location: { hash: '' },
  window: { addEventListener() {}, matchMedia: () => ({ matches: false }) },
  document: {
    body: element,
    getElementById: (id: string) => id === 'file' ? file : id === 'cancel' ? cancel : id === 'area' ? { value: 'wcag' } : element,
  },
  Worker: class {
    postMessage(data: ToWorker) { scope.onmessage!({ data }); }
    terminate() {}
  },
});
await import('../web/src/worker.ts');
await import('../web/src/main.ts');

test('replacing a video still waiting for its first picture releases its URL', async () => {
  const videos: { src: string }[] = [];
  Object.assign(document, {
    createElement() {
      const video = Object.assign(new EventTarget(), { src: '', removeAttribute() {}, load() {} });
      videos.push(video);
      return video;
    },
  });
  for (let i = 0; i < 2; i++) {
    file.files = [new File(['video'], `${i}.mp4`)];
    file.dispatchEvent(new Event('change'));
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(videos.length, 2);
  await assert.rejects(fetch(videos[0].src));
  assert.equal(await (await fetch(videos[1].src)).text(), 'video');
  cancel.dispatchEvent(new Event('click'));
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(fetch(videos[1].src));
});

test('the page counts GIF pictures and their final hold once, before and after filtering', async () => {
  for (const loops of [1, 2]) {
    const bytes = new Uint8Array(1024);
    const writer = new omggif.GifWriter(bytes, 2, 2, loops === 1 ? {} : { loop: 0 });
    const palette = [0, 0xffffff];
    writer.addFrame(0, 0, 2, 2, [0, 0, 0, 0], { palette, delay: 10 });
    writer.addFrame(0, 0, 2, 2, [1, 1, 1, 1], { palette, delay: 390 });
    file.files = [new File([bytes.slice(0, writer.end())], 'held.gif')];
    result = Promise.withResolvers();
    file.dispatchEvent(new Event('change'));
    const { before, after } = await result.promise;
    for (const report of [before, after]) {
      assert.equal(report.media.duration, 4 * loops);
      assert.equal(report.media.frames, 2 * loops);
      assert.equal(report.media.fps, 0.5);
      assert.deepEqual(report.timeline?.t, loops === 1 ? [0, 0.1] : [0, 0.1, 4, 4.1]);
    }
  }
});
