// Screens a list of files for the command line and the Action. GIFs are decoded and checked by one thread each, so
// several run at the same time. Videos keep their turn: ffmpeg already uses every core for one of them.
import { closeSync, openSync, readSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { extname } from 'node:path';
import { Worker } from 'node:worker_threads';
import { GIF_FRAME_CACHE_BYTES } from '../core/gif.ts';
import type { Report } from '../core/types.ts';
import { screen } from './screen.ts';
import type { ScreenOptions } from './screen.ts';
import { isUrl, REFERENCE } from './sources.ts';

const MAX_THREADS = 4;
/** Pixels of all GIFs on the threads together, about 90 bytes each while they are checked. A larger one runs alone. */
const MAX_PIXELS = 4_000_000;

interface Job {
  input: string;
  pixels: number;
  resolve(report: Report): void;
  reject(error: Error): void;
}

interface Thread {
  worker: Worker;
  job: Job | null;
}

/** Pixels that a GIF is checked at, from its header. A file that cannot be read says why when it is screened. */
function gifPixels(file: string, display: ScreenOptions['display']): number {
  const head = Buffer.alloc(10);
  try {
    const fd = openSync(file, 'r');
    try {
      readSync(fd, head, 0, 10, 0);
    } finally {
      closeSync(fd);
    }
  } catch {
    return 0;
  }
  const shown = typeof display === 'object' ? display : display === 'fullscreen' ? REFERENCE : { width: 0, height: 0 };
  return Math.max(head.readUInt16LE(6) * head.readUInt16LE(8), shown.width * shown.height);
}

/**
 * Returns a function that gives the report of input `index`, or throws what screen() throws for it. Ask for every
 * input once and in order: the threads work ahead, but anything that is not a GIF starts when it is asked for.
 */
export function screenMany(inputs: string[], opts: ScreenOptions, threads = Math.min(MAX_THREADS, availableParallelism())): (index: number) => Promise<Report> {
  const gifs = inputs.map((input) => !isUrl(input) && extname(input).toLowerCase() === '.gif');
  const count = Math.min(threads, gifs.filter(Boolean).length);
  if (count < 2) return (index) => screen(inputs[index], opts);

  // The threads share the memory that one GIF may use for its decoded pictures.
  const gifOpts: ScreenOptions = { ...opts, gifCacheBytes: Math.floor(GIF_FRAME_CACHE_BYTES / count) };
  const queue: Job[] = [];
  const results = inputs.map((input, index) => {
    if (!gifs[index]) return null;
    const result = new Promise<Report>((resolve, reject) => {
      queue.push({ input, pixels: gifPixels(input, opts.display), resolve, reject });
    });
    result.catch(() => {}); // it is reported when its turn comes
    return result;
  });

  const idle: Thread[] = [];
  let running = 0;
  let pixels = 0;
  const next = (): void => {
    while (queue.length && running < count && (running === 0 || pixels + queue[0].pixels <= MAX_PIXELS)) {
      const thread = idle.pop() ?? start();
      const job = (thread.job = queue.shift()!);
      running++;
      pixels += job.pixels;
      thread.worker.postMessage({ input: job.input, opts: gifOpts });
    }
    // A thread that waits keeps the program alive.
    if (!queue.length) for (const thread of idle.splice(0)) void thread.worker.terminate();
  };
  const start = (): Thread => {
    const thread: Thread = { worker: new Worker(new URL(import.meta.url.endsWith('.ts') ? './screen-worker.ts' : './screen-worker.js', import.meta.url)), job: null };
    /** Ends the job of this thread. A thread that broke down has none left when its exit is reported as well. */
    const end = (usable: boolean, settle: (job: Job) => void): void => {
      const job = thread.job;
      if (!job) return;
      thread.job = null;
      running--;
      pixels -= job.pixels;
      if (usable) idle.push(thread);
      settle(job);
      next();
    };
    thread.worker.on('message', (m: { report: Report } | { error: string }) =>
      end(true, (job) => ('report' in m ? job.resolve(m.report) : job.reject(new Error(m.error)))));
    thread.worker.on('error', (e) => end(false, (job) => job.reject(e instanceof Error ? e : new Error(String(e)))));
    thread.worker.on('exit', (code) => end(false, (job) => job.reject(new Error(`the thread that screened this GIF stopped (code ${code})`))));
    return thread;
  };
  next();
  return (index) => results[index] ?? screen(inputs[index], opts);
}
