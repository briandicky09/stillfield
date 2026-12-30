// Reads a video frame by frame by seeking, and keeps count of the frames that were really shown. A browser can show the
// frame before the one asked for, above all when the frame rate varies, so the page asks it which one it shows. Chromium
// answers with the frame's own time (VideoFrame.timestamp). Firefox always answers 0 and WebKit often gives the time
// asked for: `named` is then false, and the page cannot promise that it read every frame.
import type { FrameTimes } from './framerate.ts';

/** Most frames read in one video: 300 s at 60 frames a second, and some room. */
const MAX_FRAMES = 20_000;
/** Seeks that may be spent on trying again, on top of one for each frame. After that a frame gets one more try. */
const SPARE = 200;
/** After so many failures in a row, frames not found or times that no frame has, the page stops checking. */
const MAX_FAILED = 5;
/** Browsers and this file both round to a microsecond. */
const SLACK = 3e-6;
/** Frames this close together cannot be told apart. */
const SAME = 1e-5;
/** Smallest first step when looking for a picture after a seek. */
const MIN_STEP = 1e-4;

/** Seeks to a time in seconds. Returns the time of the frame then shown, or null when the browser does not say. */
export type Seek = (time: number) => Promise<number | null>;

export interface Shot {
  t: number;
  target: number;
  frame: number;
  /** Start of the frame on the browser clock. */
  start: number;
  /** End of the frame on the browser clock. */
  end: number;
}

export class FrameReader {
  named = true;
  /** First picture beyond the window, only when the browser and the file agree after begin(). */
  lateStart: number | null = null;
  /** End to use for even sampling when a saved stream seeks from zero but names pictures on the file clock. */
  sampleEnd: number | null = null;
  /** Frames not yet confirmed when a browser that had named frames stopped doing so, or 0. */
  unchecked = 0;
  private failed = 0;
  /** Added to a frame's time to get the time on the browser's clock. */
  private zero = 0;
  private wanted = -1;
  /** Frames that were drawn, or only asked for when the browser does not name them. */
  private readonly read = new Set<number>();
  private readonly seen = new Set<number>();
  private spare = SPARE;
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

  private middle(frame: number): number {
    const next = frame + 1 < this.frames.at.length ? this.start(frame + 1) : this.end;
    return Math.min(this.end, Math.max(0, (this.start(frame) + next) / 2));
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

  /** The frame with exactly this time, or -1. A browser that keeps giving other times does not name its frames. */
  private name(time: number | null): number {
    if (time !== null) {
      const frame = this.frameAt(time + SLACK);
      if (Math.abs(this.start(frame) - time) <= SLACK) {
        this.seen.add(frame);
        return frame;
      }
    }
    // One confirmed frame proves nothing, because Firefox gives every frame the time of the first.
    if (this.read.size < 2) this.named = false;
    else this.fail();
    return -1;
  }

  private fail(): void {
    if (!this.named || ++this.failed < MAX_FAILED) return;
    this.named = false;
    if (this.seen.size >= 2) this.unchecked = this.unread().missed;
  }

  /**
   * Finds out if the browser names its frames, and where its clock starts: at the start of the file, or at the first
   * frame shown. False when frames cannot be found by their times: the file starts late or is trimmed, and the browser
   * does not say what it makes of that. `initialTime` is the browser position before any seeks.
   */
  async begin(initialTime = 0, position?: () => number): Promise<boolean> {
    const { at, from, to } = this.frames;
    const time = await this.seek(0);
    if (time !== null && Math.abs(time - at[from]) > SLACK && Math.abs(time) <= SLACK) this.zero = -at[from];
    const first = this.name(time);
    const start = this.start(0);
    // A saved stream can start beyond the cap. The browser must have opened there too, and seeks far into the window
    // must still show that first picture. A browser that seeks from its first picture shows a later one there, if one
    // starts in the first half. A seek can be done before its picture is up, so one answer is not enough.
    const pastEnd = this.whole ? start > this.end + SLACK : start >= this.end;
    const telling = to > 1 && at[1] - at[0] < this.end / 2;
    if (from === 0 && pastEnd && initialTime >= this.end && Math.abs(initialTime - start) <= SLACK) {
      // Even without frame timestamps a player can clamp its position to the first picture on every seek.
      const atStart = () => position !== undefined && Math.abs(position() - start) <= SLACK;
      let clamped = (first === 0 || time === null) && atStart();
      let same = first === 0 && telling;
      if (clamped || same) {
        for (const part of [1, 0.75, 1]) {
          const stamp = await this.seek(this.end * part);
          const shown = stamp === null ? -1 : this.name(stamp);
          clamped &&= atStart() && (stamp === null || shown === 0);
          same &&= shown === 0;
          if (clamped || same) continue;
          // WebKit can instead seek from zero and repeat a later picture for the rest of the window. Keep the
          // samples from zero if the end of the recorded span and two distant seeks all give that same picture.
          const span = (this.frames.end ?? Infinity) - start;
          if (first === 0 && shown > 0 && span > 0 && span < this.end * 0.75 && at[shown] >= start + span / 2
            && this.name(await this.seek(span)) === shown && this.name(await this.seek(this.end * 0.75)) === shown
            && this.name(await this.seek(this.end)) === shown) this.sampleEnd = span;
          return false;
        }
        this.lateStart = start;
        return true;
      }
    }
    if (this.named && to - from > 1) {
      // WebKit names the first frame by the clock of the file, but seeks on one that starts with that frame.
      if (this.start(from) > SLACK && this.name(await this.seek(this.middle(from))) !== from) return false;
      if (to - from > 2) await this.show(this.middle(from + 1), from + 1);
      this.read.clear();
      this.wanted = -1;
    }
    return this.named || (Math.abs(this.start(from)) <= SLACK && from === 0 && to === at.length);
  }

  /** The middle of every frame, or null when there are too many. `hold` is how long the last frame stays at most. */
  everyFrame(hold: number): Shot[] | null {
    const count = this.frames.at.length;
    const shots: Shot[] = [];
    for (let frame = 0; frame < count; frame++) {
      const t = this.start(frame);
      const next = frame + 1 < count
        ? this.start(frame + 1)
        : this.frames.holdEnd !== undefined && this.frames.holdEnd > t + SAME
          ? this.frames.holdEnd
          : t + hold;
      if (t < -SLACK || next - t < SAME) continue;
      if (this.whole ? t > this.end + SLACK : t >= this.end) break;
      if (shots.length === MAX_FRAMES) return null;
      const targetEnd = Math.min(next, this.end);
      shots.push({ t: Math.max(0, t), target: Math.max(0, (t + targetEnd) / 2), frame, start: t, end: next });
    }
    this.spare = SPARE + shots.length;
    return shots;
  }

  /** Samples at an even rate, and the last frame, which can be shorter than the time between two samples. */
  evenly(fps: number): Shot[] {
    const shots: Shot[] = [];
    const count = Math.max(1, Math.ceil(this.end * fps - 1e-6));
    const finish = (frame: number) => {
      if (frame + 1 < this.frames.at.length) return this.start(frame + 1);
      const start = this.start(frame);
      if (this.frames.holdEnd !== undefined && this.frames.holdEnd > start + SAME) return this.frames.holdEnd;
      if (this.frames.end !== undefined && this.frames.end > start + SAME) return this.frames.end;
      return start + (frame > 0 ? start - this.start(frame - 1) : 1 / fps);
    };
    for (let i = 0; i < count; i++) {
      const t = i / fps;
      const target = t + Math.min(this.end - t, 1 / fps) / 2;
      const frame = this.frameAt(target);
      // A frame that can be found by name needs no second look, and is found best from its middle.
      if (!this.named) shots.push({ t, target, frame, start: this.start(frame), end: finish(frame) });
      else if (frame !== shots.at(-1)?.frame) shots.push({ t, target: this.middle(frame), frame, start: this.start(frame), end: finish(frame) });
    }
    const last = this.frames.to - 1;
    const t = this.start(last);
    if (this.whole && last > shots.at(-1)!.frame && t <= this.end) shots.push({ t, target: (t + this.end) / 2, frame: last, start: t, end: finish(last) });
    this.spare = SPARE + shots.length;
    return shots;
  }

  /**
   * Puts a frame on screen: first at `target`, then later or earlier until the browser names the right one. True when
   * it did, and `drawn` must then confirm the picture.
   */
  async show(target: number, frame: number): Promise<boolean> {
    if (frame === this.wanted) this.spare--;
    this.wanted = frame;
    // Now and then a browser reports the seek done while the frame before it is still up, which can mislead one search.
    for (let round = 0; this.named && round < 2; round++) {
      if (round) this.spare--;
      if (await this.search(target, frame, this.name(await this.seek(target)))) return true;
      // A browser that gives every frame the same time does not name them.
      if (this.seen.size < 2) this.named = false;
    }
    // A hold shorter than the first search step can be jumped over even when the browser still reports trustworthy
    // times. Count the missing picture, but do not let a burst of such holds turn off checks on later pictures.
    if (frame + 1 === this.frames.at.length || this.start(frame + 1) - this.start(frame) >= MIN_STEP) this.fail();
    if (!this.named) {
      this.read.add(frame);
      await this.seek(target);
    }
    return false;
  }

  /** Seeks around a target, where `shown` was on screen, until the frame is up. */
  private async search(target: number, frame: number, shown: number): Promise<boolean> {
    const start = this.start(frame);
    let time = target;
    let lo = frame ? Math.min(target, this.start(frame - 1)) : 0;
    let hi = Infinity;
    const half = Math.max(0, this.middle(frame) - start);
    let step = Math.max(MIN_STEP, half / 2);
    // Frames can be reached from a stretch about as long as the time since the frame before.
    const enough = Math.max(SLACK, Math.min(half, frame ? start - this.start(frame - 1) : Infinity) / 8);
    while (shown !== frame) {
      if (shown < 0 || this.spare <= 0) return false;
      if (shown < frame) lo = time;
      else hi = time;
      const next = hi === Infinity ? Math.min(lo + step, this.end) : (lo + hi) / 2;
      if (hi - lo < enough || next === time) return false;
      time = next;
      step *= 2;
      this.spare--;
      shown = this.name(await this.seek(time));
    }
    return this.named;
  }

  /** Counts the frame as read when the picture that was drawn has its time. */
  drawn(time: number | null): boolean {
    if (this.name(time) === this.wanted) this.failed = 0;
    else if (this.named) return false;
    this.read.add(this.wanted);
    return true;
  }

  /** How many frames had to be read, and how many of them were not (or, without names, were never asked for). */
  unread(): { count: number; missed: number } {
    let count = 0, missed = 0;
    for (let i = this.frames.from; i < this.frames.to; i++) {
      if (!this.whole && this.start(i) >= this.end) break;
      count++;
      if (!this.read.has(i)) missed++;
    }
    return { count, missed };
  }

  /** True when the browser named every frame of the file. A trimmed file has frames that nobody sees. */
  get complete(): boolean {
    return this.named && this.frames.from === 0 && this.frames.to === this.frames.at.length && !this.unread().missed;
  }
}
