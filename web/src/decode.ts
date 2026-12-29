// Decode in file order. Only presentation order, verified against the container, reaches the analyzer.
import type { FrameTimes } from './framerate.ts';
import type { Samples } from './samples.ts';
import type { FromWorker, ToWorker } from './protocol.ts';

const MAX_SAMPLE = 16 << 20;
const READ_AHEAD = 1 << 20;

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

/** On any doubt the caller discards this analysis and starts a new one by seeking. */
export async function decodeVideo(blob: Blob, video: HTMLVideoElement, samples: Samples, frames: FrameTimes,
  ctx: OffscreenCanvasRenderingContext2D, worker: Worker, start: Extract<ToWorker, { type: 'start' }>, signal: AbortSignal,
  limit: number): Promise<boolean> {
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
  // Browsers can choose different default matrices for the same untagged SD video.
  const first = new VideoFrame(video);
  try {
    if (first.colorSpace.matrix) config.colorSpace = first.colorSpace.toJSON();
  } finally {
    first.close();
  }
  const stamps = timestamps(samples, frames, blob.size);
  if (!stamps || !(await VideoDecoder.isConfigSupported(config)).supported) return false;
  signal.throwIfAborted();
  // Stop after the last needed sample in decode order. A B frame may need a reference beyond the cap.
  let count = stamps.length;
  if (to < frames.to) {
    const last = Math.round(at[to - 1] * 1e6);
    while (count && stamps[count - 1] > last) count--;
  }
  const prefix = count < stamps.length ? stamps.slice(0, count).sort() : null;
  // The element already has its first picture. Check the actual pixels after rotation, cropping and scaling.
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(video, 0, 0, width, height);
  const reference = ctx.getImageData(0, 0, width, height).data;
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
        const shape = [frame.codedWidth, frame.codedHeight, frame.displayWidth, frame.displayHeight, rect.x, rect.y, frame.format].join('/');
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
          for (let p = 0; p < pixels.length; p++) if (Math.abs(pixels[p] - reference[p]) > 2) return fail();
          worker.postMessage(start);
        }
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
    return !failed && received === count && sent === to - from;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', close);
    worker.removeEventListener('message', progress);
    close();
  }
}
