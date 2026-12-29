// Decode in file order. Only presentation order, verified against the container, reaches the analyzer.
import type { FrameTimes } from './framerate.ts';
import type { Samples } from './samples.ts';
import type { FromWorker, ToWorker } from './protocol.ts';

const MAX_SAMPLE = 16 << 20;
const READ_AHEAD = 1 << 20;
/** The video is compared with the element at its start and once in each of so many parts. */
const PARTS = 8;

/** Join each byte range to its time on the movie clock, including pictures before a cut. */
function timestamps({ list }: Samples, { at }: FrameTimes, size: number): Float64Array | null {
  if (list.length !== at.length || !list[0]?.key) return null;
  const order = list.map((_, i) => i).sort((a, b) => list[a].pts - list[b].pts);
  const stamps = new Float64Array(list.length);
  for (let i = 0; i < order.length; i++) {
    const index = order[i];
    const sample = list[index];
    const stamp = Math.round(at[i] * 1e6);
    if (!Number.isSafeInteger(stamp) || (i && stamp <= stamps[order[i - 1]])) return null;
    if (sample.size <= 0 || sample.size > MAX_SAMPLE || sample.offset < 0 || sample.offset + sample.size > size) return null;
    stamps[index] = stamp;
  }
  return stamps;
}

/** More than two levels apart anywhere. */
const differ = (a: Uint8ClampedArray, b: Uint8ClampedArray) => a.some((v, p) => Math.abs(v - b[p]) > 2);

/** Every 7th pixel, enough to know a picture again down to its edges, and how much of a wrong colour conversion
 *  those would show: most in colours and middle greys, nothing in black or white. */
function sample(pixels: Uint8ClampedArray): { dots: Uint8ClampedArray; score: number } {
  const dots = new Uint8ClampedArray(Math.ceil(pixels.length / 28) * 3);
  let score = 0;
  for (let p = 0, q = 0; p < pixels.length; p += 28) {
    const r = dots[q++] = pixels[p], g = dots[q++] = pixels[p + 1], b = dots[q++] = pixels[p + 2];
    const high = Math.max(r, g, b), low = Math.min(r, g, b);
    score += high - low + Math.min(low, 255 - high);
  }
  return { dots, score };
}

/** On any doubt the caller discards this analysis and starts a new one by seeking. Where a browser counts the time from
 *  can depend on earlier seeks, so `video` stays as it is and all pictures are compared with a second element. */
export async function decodeVideo(blob: Blob, video: HTMLVideoElement, samples: Samples, frames: FrameTimes,
  ctx: OffscreenCanvasRenderingContext2D, worker: Worker, start: Extract<ToWorker, { type: 'start' }>, signal: AbortSignal,
  limit: number, waitFor: (event: 'loadeddata' | 'seeked', video: HTMLVideoElement) => Promise<void>): Promise<boolean> {
  const { config, list, turns } = samples;
  const { at, from } = frames;
  let to = frames.to;
  if (video.duration > limit) {
    // On a saved stream the browser may count from the first picture. Let seeking establish its clock.
    if (at[from] !== 0) return false;
    while (to > from && at[to - 1] >= limit) to--;
  }
  const { width, height } = ctx.canvas;
  if (from >= to || at[from] < 0 || at[to - 1] > video.duration + 0.001) return false;
  const stamps = timestamps(samples, frames, blob.size);
  if (!stamps) return false;
  // Stop after the last needed sample in decode order. A B frame may need a reference beyond the cap.
  let count = stamps.length;
  if (to < frames.to) {
    const last = Math.round(at[to - 1] * 1e6);
    while (count && stamps[count - 1] > last) count--;
  }
  const prefix = count < stamps.length ? stamps.slice(0, count).sort() : null;
  // Compare the actual pixels, after rotation, cropping and scaling.
  const twin = document.createElement('video');
  const seekTo = (time: number) => {
    twin.currentTime = time;
    return waitFor('seeked', twin);
  };
  const onScreen = () => {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(twin, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height).data;
  };
  type Dots = ReturnType<typeof sample>;
  /** The most telling picture of each part, with the ones before and after it. */
  const picks: { i: number; near: Dots[] }[] = [];
  let before: Dots[] = [];
  let failed = false, received = 0, sent = 0, analyzed = 0;
  let wake = () => {};
  const fail = () => { failed = true; wake(); };
  const progress = (e: MessageEvent<FromWorker>) => {
    if (e.data.type === 'progress') { analyzed = e.data.frames; wake(); }
    if (e.data.type === 'error') fail();
  };
  let geometry: string | undefined;
  const decoder = new VideoDecoder({
    error: fail,
    output(frame) {
      try {
        if (failed || signal.aborted) return;
        const i = received++;
        const rect = frame.visibleRect;
        if (i >= count || frame.timestamp !== (prefix?.[i] ?? Math.round(at[i] * 1e6))
          || !rect || rect.width !== config.codedWidth || rect.height !== config.codedHeight) return fail();
        // The colours can change too, where two recordings were joined. The element may not follow in the same way.
        const { primaries, transfer, matrix, fullRange } = frame.colorSpace;
        const shape = [frame.codedWidth, frame.codedHeight, frame.displayWidth, frame.displayHeight, rect.x, rect.y, frame.format,
          primaries, transfer, matrix, fullRange].join('/');
        // The element brings HDR light down by what the file says of its brightness. The decoder does not know that.
        if (/pq|hlg/.test(String(transfer))) return fail();
        geometry ??= shape;
        if (geometry !== shape) return fail();
        if (i < from || i >= to) return;
        ctx.clearRect(0, 0, width, height);
        ctx.save();
        try {
          ctx.translate(width / 2, height / 2);
          ctx.rotate(turns * Math.PI / 2);
          const w = turns % 2 ? height : width, h = turns % 2 ? width : height;
          ctx.drawImage(frame, -w / 2, -h / 2, w, h);
        } finally {
          ctx.restore();
        }
        const pixels = ctx.getImageData(0, 0, width, height).data;
        // A silent draw failure leaves transparent pixels. Alpha video uses the element's white background path.
        for (let p = 3; p < pixels.length; p += 4) if (pixels[p] !== 255) return fail();
        if (!sent) {
          // The second element still has its first picture.
          if (differ(pixels, onScreen())) return fail();
          worker.postMessage(start);
        }
        const part = Math.floor(((i - from) * PARTS) / (to - from));
        const dots = sample(pixels);
        for (const pick of picks) if (pick?.i === i - 1) pick.near.push(dots);
        if (!(picks[part]?.near[0].score >= dots.score)) picks[part] = { i, near: [dots, ...before] };
        before = [dots];
        worker.postMessage({ type: 'frame', data: pixels.buffer, t: at[i] } satisfies ToWorker, [pixels.buffer]);
        sent++;
      } catch {
        fail();
      } finally {
        frame.close();
        wake();
      }
    },
  });
  const close = () => {
    if (decoder.state !== 'closed') decoder.close();
    wake();
  };
  signal.addEventListener('abort', close);
  worker.addEventListener('message', progress);
  decoder.ondequeue = () => wake();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    twin.muted = true;
    twin.preload = 'auto';
    twin.playsInline = true;
    twin.src = video.src;
    await waitFor('loadeddata', twin);
    // Chromium can say that it has loaded a moment before the first picture is there.
    let first: VideoFrame | undefined;
    for (let tries = 20; !first; tries--) {
      try {
        first = new VideoFrame(twin);
      } catch {
        if (!tries) return false;
        await new Promise((r) => setTimeout(r, 50));
        signal.throwIfAborted();
      }
    }
    // Browsers can choose different default matrices for the same untagged SD video.
    if (first.colorSpace.matrix) config.colorSpace = first.colorSpace.toJSON();
    first.close();
    const { supported } = await VideoDecoder.isConfigSupported(config);
    if (!supported || signal.aborted) return false;
    decoder.configure(config);
    let block = new Uint8Array(), base = 0;
    for (let i = 0; i < count; i++) {
      // The worker reports every 15 pictures. Bound both its backlog and the decoder's reorder buffer.
      while (!failed && !signal.aborted && (decoder.decodeQueueSize >= 6 || sent - analyzed >= 15 || i - received >= 32)) {
        await new Promise<void>((resolve) => { wake = resolve; timer = setTimeout(fail, 10000); });
        clearTimeout(timer);
      }
      if (failed || signal.aborted) return false;
      const { offset, size, key } = list[i];
      // One file read for nearby samples, even with interleaved audio or fragment headers.
      // A single large sample still gets its own read. Never read beyond the last needed chunk.
      if (offset < base || offset + size > base + block.length) {
        let end = offset + size;
        for (let j = i + 1; j < count && j < i + 32; j++) {
          const next = list[j];
          if (next.offset < end || next.offset + next.size - offset > READ_AHEAD) break;
          end = next.offset + next.size;
        }
        base = offset;
        block = new Uint8Array(await blob.slice(base, end).arrayBuffer());
        if (failed || signal.aborted || block.length !== end - base) return false;
      }
      const data = block.subarray(offset - base, offset - base + size);
      decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: stamps[i], data }));
    }
    timer = setTimeout(close, 10000);
    await decoder.flush();
    clearTimeout(timer);
    close();
    if (failed || received !== count || sent !== to - from) return false;
    // A black first picture looks the same in any colours. So the element must show the most telling later ones as well.
    if (twin.duration !== video.duration) await seekTo(Number.isFinite(twin.duration) ? twin.duration : 1e101); // finds the real end
    const kept = picks.filter(Boolean); // a short video can leave parts empty
    const top = Math.max(...kept.map((pick) => pick.near[0].score));
    let proven = false;
    for (const { i, near } of kept) {
      const next = i + 1 < at.length ? at[i + 1] : Math.max(at[i], video.duration);
      let found = false, elsewhere = true;
      // A browser can stay on the picture before or after the one asked for, and can show a new one a little late.
      for (const [part, wait] of [[0.5, 0], [0.5, 50], [0.75, 50], [0.25, 50]]) {
        await seekTo(at[i] + (next - at[i]) * part);
        if (wait) await new Promise((r) => setTimeout(r, wait));
        signal.throwIfAborted();
        const { dots } = sample(onScreen());
        const same = near.filter((picture) => !differ(picture.dots, dots));
        found ||= same.length > 0;
        proven ||= same.some((picture) => picture.score * 2 >= top);
        if (same.includes(near[0])) break;
        // Chromium cannot reach every picture, but names the one it shows. Another one says nothing about these colours.
        const shown = new VideoFrame(twin);
        const time = shown.timestamp;
        shown.close();
        const named = time > 0 ? at.findIndex((t) => Math.round(t * 1e6) === time) : -1;
        elsewhere &&= named >= 0 && Math.abs(named - i) > 1;
      }
      if (!found && !elsewhere) return false;
    }
    return proven;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', close);
    worker.removeEventListener('message', progress);
    close();
    twin.removeAttribute('src');
    twin.load();
  }
}
