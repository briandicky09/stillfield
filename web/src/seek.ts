// Reads a video frame by frame by seeking, and keeps count of the frames that were really shown. A browser can show the
// frame before the one asked for, above all when the frame rate varies, so the page asks it which one it shows. Chromium
// answers with the frame's own time (VideoFrame.timestamp). Firefox always answers 0 and WebKit often gives the time
// asked for: `named` is then false, and the page cannot promise that it read every frame.
import type { FrameTimes } from './framerate.ts';

/** Most frames read in one video, and most seeks that try again: 300 s at 60 frames a second, and some room. */
const MAX_FRAMES = 20_000;
const MAX_TRIES = 28;
/** Browsers and this file both round to a microsecond. */
const SLACK = 3e-6;
/** Frames this close together cannot be told apart. */
const SAME = 1e-5;

/** Seeks to a time in seconds. Returns the time of the frame then shown, or null when the browser does not say. */
export type Seek = (time: number) => Promise<number | null>;

export interface Shot {
  t: number;
  target: number;
  frame: number;
}

export class FrameReader {
  named = true;
  /** Added to a frame's time to get the time on the browser's clock. */
  private zero = 0;
  private wanted = -1;
  /** Frames that were drawn, or only asked for when the browser does not name them. */
  private readonly read = new Set<number>();
  private readonly seen = new Set<number>();
  private spare = MAX_FRAMES;
  private readonly frames: FrameTimes;
  private readonly end: number;
  private readonly whole: boolean;
  private readonly seek: Seek;

  /** `end` is where screening ends, and `whole` says that the video ends there too. */
  constructor(frames: FrameTimes, end: number, whole: boolean, seek: Seek) {
    this.frames = frames;
    this.end = end;
    this.whole = whole;
    this.seek = seek;
  }

  private start(frame: number): number {
    return this.frames.at[frame] + this.zero;
  }

  /** The last frame that starts at or before a time. */
  frameAt(time: number): number {
    let lo = 0, hi = this.frames.at.length;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.start(mid) <= time) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /** The frame with exactly this time. Any other time means that the browser does not name its frames. */
  private name(time: number | null): number {
    if (time !== null) {
      const frame = this.frameAt(time + SLACK);
      if (Math.abs(this.start(frame) - time) <= SLACK) {
        this.seen.add(frame);
        return frame;
      }
    }
    this.named = false;
    return -1;
  }

  /** Finds out where the browser's clock starts: at the start of the file, or at the first frame shown. */
  async begin(): Promise<void> {
    const first = this.frames.at[this.frames.from];
    const time = await this.seek(0);
    if (time !== null && Math.abs(time - first) > SLACK && Math.abs(time) <= SLACK) this.zero = -first;
    this.name(time);
  }

  /** The middle of every frame, or null when there are too many. `hold` is how long the last frame stays at most. */
  everyFrame(hold: number): Shot[] | null {
    const count = this.frames.at.length;
    const shots: Shot[] = [];
    for (let frame = 0; frame < count; frame++) {
      const t = this.start(frame);
      const next = frame + 1 < count ? this.start(frame + 1) : t + hold;
      if (t < -SLACK || next - t < SAME) continue;
      if (this.whole ? t > this.end + SLACK : t >= this.end) break;
      if (shots.length === MAX_FRAMES) return null;
      shots.push({ t: Math.max(0, t), target: Math.max(0, (t + Math.min(next, this.end)) / 2), frame });
    }
    return shots;
  }

  /** Puts a frame on screen: first at `target`, then later or earlier until the browser names the right one. */
  async show(target: number, frame: number): Promise<void> {
    this.wanted = frame;
    const first = await this.seek(target);
    let shown = this.named ? this.name(first) : -1;
    if (!this.named) this.read.add(frame);
    if (!this.named || shown === frame) return;
    let time = target;
    let lo = frame ? Math.min(target, this.start(frame - 1)) : 0;
    let hi = Infinity;
    let step = Math.max(1e-4, (target - this.start(frame)) / 2);
    for (let i = 0; i < MAX_TRIES && this.spare > 0; i++) {
      if (shown < frame) lo = time;
      else hi = time;
      const next = hi === Infinity ? Math.min(lo + step, this.end) : (lo + hi) / 2;
      if (next === time) break;
      time = next;
      step *= 2;
      this.spare--;
      shown = this.name(await this.seek(time));
      if (shown === frame) return;
      if (!this.named) break;
    }
    // A browser that gives every frame the same time does not name them.
    if (this.seen.size < 2) this.named = false;
    if (!this.named) this.read.add(frame);
    await this.seek(target);
  }

  /** Counts the frame as read when it is still the one on screen after it was drawn. */
  drawn(time: number | null): boolean {
    if (!this.named) return true;
    if (this.name(time) !== this.wanted) return false;
    this.read.add(this.wanted);
    return true;
  }

  /** How many frames had to be read, and how many of them were not (or, without names, were never asked for). */
  count(): { frames: number; missed: number } {
    let frames = 0, missed = 0;
    for (let i = this.frames.from; i < this.frames.to; i++) {
      if (!this.whole && this.start(i) >= this.end) break;
      frames++;
      if (!this.read.has(i)) missed++;
    }
    return { frames, missed };
  }

  /** True when the browser named every frame of the file. A trimmed file has frames that nobody sees. */
  get complete(): boolean {
    return this.named && this.frames.from === 0 && this.frames.to === this.frames.at.length && !this.count().missed;
  }
}
