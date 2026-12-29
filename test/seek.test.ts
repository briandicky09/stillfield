// Reading every frame by seeking, against invented browsers that show and name frames in the ways real ones do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FrameReader, type Seek } from '../web/src/seek.ts';

const holds = [50, 80, 50, 20, 40, 150, 30, 90];
const varied = Float64Array.from({ length: 48 }, (_, i) => (Math.floor(i / 8) * 510 + holds.slice(0, i % 8).reduce((a, b) => a + b, 0)) / 1000);
const steady = (fps: number, n: number) => Float64Array.from({ length: n }, (_, i) => i / fps);
const us = (t: number) => Math.round(t * 1e6) / 1e6;
/** The frame on screen at a time. */
const due = (at: Float64Array, time: number) => Math.max(0, at.findLastIndex((t) => t <= time + 1e-9));

/** Reads a whole video and returns the frames drawn at each step. */
async function readAll(at: Float64Array, end: number, shown: (time: number) => number, name: (frame: number, time: number) => number | null, from = 0, to = at.length, picture = name) {
  let frame = 0, now = 0, seeks = 0;
  const seek: Seek = async (time) => {
    assert.ok(time >= 0 && time <= end, `sought ${time}`);
    seeks++;
    now = time;
    frame = shown(time);
    return name(frame, time);
  };
  const reader = new FrameReader({ at, from, to }, end, true, seek);
  await reader.begin();
  const drawn: number[] = [];
  for (const shot of reader.everyFrame(0.04)!) {
    // As the page does: when the picture that was drawn is not the one, it tries again.
    let tries = 5;
    while (tries-- && (await reader.show(shot.target, shot.frame)) && !reader.drawn(picture(frame, now)));
    drawn.push(frame);
  }
  return { reader, drawn, seeks };
}

test('a browser that shows and names the right frame needs one seek for each, and two to begin', async () => {
  for (const at of [steady(24, 72), steady(60, 180), steady(240, 480), varied]) {
    const r = await readAll(at, at[at.length - 1] + 0.01, (t) => due(at, t), (f) => us(at[f]));
    assert.deepEqual(r.drawn, [...at.keys()]);
    assert.equal(r.reader.complete, true);
    assert.equal(r.seeks, at.length + 2);
  }
});

test('a browser that shows the frame before the one asked for is sought again until the right one is up', async () => {
  // Chromium drops the frames that end before the time asked for, and takes every hold to be as long as the average.
  const average = varied[47] / 47;
  const shown = (time: number) => Math.min(due(varied, time), varied.filter((t) => t + average <= time).length);
  const r = await readAll(varied, varied[47] + 0.09, shown, (f) => us(varied[f]));
  assert.deepEqual(r.drawn, [...varied.keys()]);
  assert.equal(r.reader.complete, true);
});

test('a seek that is reported too early is sought again', async () => {
  const at = steady(30, 90);
  let up = 0, seeks = 0;
  // Every seventh seek still shows the frame that was up before it.
  const shown = (time: number) => (up = ++seeks % 7 ? due(at, time) : up);
  const r = await readAll(at, 3, shown, (f) => us(at[f]));
  assert.deepEqual(r.drawn, [...at.keys()]);
  assert.equal(r.reader.complete, true);
});

test('a frame that never comes up is counted, and the others are still read', async () => {
  const at = steady(30, 30);
  const r = await readAll(at, 1, (t) => (due(at, t) === 7 ? 6 : due(at, t)), (f) => us(at[f]));
  assert.equal(r.reader.complete, false);
  assert.deepEqual(r.reader.unread(), { count: 30, missed: 1 });
});

test('frames shown at the same time cannot both be read', async () => {
  const at = Float64Array.from([0, 0.04, 0.04, 0.08]);
  const r = await readAll(at, 0.12, (t) => due(at, t), (f) => us(at[f]));
  assert.deepEqual(r.reader.unread(), { count: 4, missed: 1 });
});

test('a browser that does not name its frames is not believed', async () => {
  const at = steady(30, 30);
  for (const name of [() => 0, () => null, (_: number, time: number) => time]) {
    const r = await readAll(at, 1, (t) => due(at, t), name);
    assert.equal(r.reader.named, false);
    assert.equal(r.reader.complete, false);
    // Every frame was asked for, so the count alone gives no reason to warn.
    assert.deepEqual(r.reader.unread(), { count: 30, missed: 0 });
    assert.deepEqual(r.drawn, [...at.keys()]);
  }
});

test('the first frame can start late, on the clock of the file or on one that starts with it', async () => {
  const at = steady(25, 50).map((t) => t + 0.7);
  const file = await readAll(at, 2.7, (t) => due(at, t), (f) => us(at[f]));
  assert.equal(file.reader.complete, true);
  const zero = at.map((t) => t - 0.7);
  const own = await readAll(at, 2, (t) => due(zero, t), (f) => us(zero[f]));
  assert.equal(own.reader.complete, true);
  assert.deepEqual(own.drawn, [...at.keys()]);
  // A browser that names frames by one clock and seeks by the other cannot be used.
  const mixed = new FrameReader({ at, from: 0, to: 50 }, 2.7, true, async (t) => us(at[due(zero, t)]));
  assert.equal(await mixed.begin(), false);
});

test('a late start needs agreement from the browser at both ends of the window', async () => {
  const at = Float64Array.of(301, 301.1, 301.2);
  const make = (seek: Seek) => new FrameReader({ at, from: 0, to: 3 }, 300, false, seek);
  const file = make(async () => 301);
  assert.equal(await file.begin(301), true);
  assert.equal(file.lateStart, 301);
  const own = make(async (t) => us(at[due(at, t + 301)] - 301));
  assert.equal(await own.begin(0), true);
  assert.equal(own.lateStart, null);
  assert.deepEqual(own.everyFrame(0.1)?.map((s) => s.frame), [0, 1, 2]);
  // A mixed clock, an unidentified picture or a browser that opened at zero must keep the fallback.
  for (const last of [301.2, null]) {
    const mixed = make(async (t) => t === 0 ? 301 : last);
    assert.equal(await mixed.begin(301), false);
    assert.equal(mixed.lateStart, null);
  }
  // It seeks from its first picture and names the times of the file, but the first seek or two still show the picture before.
  for (const late of [1, 2]) {
    let seeks = 0;
    const slow = make(async (t) => t === 0 || ++seeks <= late ? 301 : 301.2);
    assert.equal(await slow.begin(301), false);
    assert.equal(slow.lateStart, null);
  }
  // With one picture, or a first one that stays longer than the window, both ends look the same on either clock.
  for (const times of [[301], [301, 460], [301, 601]]) {
    const held = new FrameReader({ at: Float64Array.from(times), from: 0, to: times.length }, 300, false, async () => 301);
    await held.begin(301);
    assert.equal(held.lateStart, null);
  }
  // At the end of a whole file, everyFrame still includes the last picture.
  const one = new FrameReader({ at: Float64Array.of(301), from: 0, to: 1 }, 301, true, async () => 301);
  assert.equal(await one.begin(301), true);
  assert.equal(one.lateStart, null);
  assert.equal(one.everyFrame(0.1)?.length, 1);
  const stuck = make(async () => 301);
  assert.equal(await stuck.begin(0), false);
  assert.equal(stuck.lateStart, null);
});

test('a saved stream without frame names needs a clamped position after every seek', async () => {
  for (const moves of [false, true]) {
    let position = 1000;
    const reader = new FrameReader({ at: Float64Array.of(1000, 1000.04), from: 0, to: 2 }, 300, false, async (t) => {
      if (moves && t === 225) position = t;
      return null;
    });
    await reader.begin(1000, () => position);
    assert.equal(reader.lateStart, moves ? null : 1000);
  }
});

test('a saved stream that seeks from zero must still be sampled, up to the end the player confirms', async () => {
  const at = steady(30, 180).map((t) => 1000 + t);
  for (const repeats of [true, false]) {
    // WebKit reports a six second recording as over 1000 s long. Seeks to 6, 225 and 300 s show the same picture.
    const reader = new FrameReader({ at, from: 0, to: 180, end: 1006 }, 300, false, async (t) =>
      t === 0 ? 1000 : !repeats && t === 6 ? 1004 : 1005.9);
    assert.equal(await reader.begin(1000), false);
    assert.equal(reader.lateStart, null);
    assert.equal(reader.sampleEnd, repeats ? 6 : null);
  }
});

test('an even rate also reads a last frame that is shorter than its samples', () => {
  const at = steady(24, 72);
  const reader = new FrameReader({ at, from: 0, to: 72 }, at[71] + 0.001, true, async () => null);
  const shots = reader.evenly(30);
  // Samples that would only see the same frame again are left out.
  assert.deepEqual([shots.length, shots.at(-1)!.frame, shots.at(-1)!.t], [72, 71, at[71]]);
  assert.equal(new Set(shots.map((s) => s.frame)).size, 72);
});

test('a trimmed video needs only the frames it shows, but is not called complete', async () => {
  const at = steady(25, 50).map((t) => t - 0.4);
  const r = await readAll(at, 1.56, (t) => due(at, t), (f) => us(at[f]), 10);
  assert.deepEqual(r.reader.unread(), { count: 40, missed: 0 });
  assert.equal(r.reader.complete, false);
  const silent = new FrameReader({ at, from: 10, to: 50 }, 1.56, true, async () => 0);
  assert.equal(await silent.begin(), false);
});

test('a video with too many frames to read one by one is left to sampling', () => {
  const reader = (n: number, fps: number) => new FrameReader({ at: steady(fps, n), from: 0, to: n }, 300, true, async () => null);
  assert.equal(reader(18_000, 60).everyFrame(1 / 60)?.length, 18_000);
  assert.equal(reader(36_000, 120).everyFrame(1 / 120), null);
});

test('a picture that changed before it was drawn is not counted', async () => {
  const at = steady(30, 30);
  let now = 0;
  const reader = new FrameReader({ at, from: 0, to: 30 }, 1, true, async (t) => us(at[due(at, (now = t))]));
  assert.equal(await reader.begin(), true);
  assert.equal(await reader.show(5.5 / 30, 5), true);
  assert.equal(reader.drawn(us(at[6])), false);
  assert.equal(reader.unread().missed, 30);
  assert.equal(await reader.show(5.5 / 30, 5), true);
  assert.equal(reader.drawn(us(at[due(at, now)])), true);
  assert.equal(reader.unread().missed, 29);
});

test('frames after the browser stops naming them are never taken for read', async () => {
  const at = varied;
  const end = at[47] + 0.09;
  // The time is still right, but from frame 8 on the picture cannot be had.
  const lost = await readAll(at, end, (t) => due(at, t), (f) => us(at[f]), 0, 48, (f) => (f < 8 ? us(at[f]) : null));
  assert.equal(lost.reader.named, false);
  assert.equal(lost.reader.complete, false);
  assert.equal(lost.reader.unchecked, 40);
  // From frame 8 on the browser answers with the time asked for.
  const other = await readAll(at, end, (t) => due(at, t), (f, t) => (f < 8 ? us(at[f]) : t));
  assert.equal(other.reader.named, false);
  assert.equal(other.reader.unchecked, 40);
});

test('one frame with a time that is not in the file is counted, and the others are still checked', async () => {
  const at = steady(30, 60);
  const r = await readAll(at, 2, (t) => due(at, t), (f) => us(at[f]) + (f === 20 ? 0.001 : 0));
  assert.equal(r.reader.named, true);
  assert.deepEqual(r.reader.unread(), { count: 60, missed: 1 });
});

test('when no frame can be found any more, the others are asked for without a check', async () => {
  const at = steady(30, 60);
  // From frame 20 on the browser shows the first or the last frame, whatever it is asked for.
  const astray = (t: number) => (due(at, t) < 20 ? due(at, t) : due(at, t) % 2 ? 59 : 0);
  const r = await readAll(at, 2, astray, (f) => us(at[f]));
  assert.equal(r.reader.named, false);
  assert.equal(r.reader.unchecked, 40);
  assert.ok(r.seeks < 200, `${r.seeks} seeks`);
});

test('a browser that shows only two frames of the video gets a warning', async () => {
  const at = steady(30, 90);
  const r = await readAll(at, 3, (t) => (t < 1 ? 0 : 60), (f) => us(at[f]));
  assert.ok(r.reader.unchecked >= 88, `${r.reader.unchecked}`);
});

test('trying again comes to an end when many frames cannot be reached', async () => {
  const at = steady(60, 18_000);
  const r = await readAll(at, 300, (t) => Math.min(17_999, Math.floor(t * 60 + 1e-6)) & ~1, (f) => us(at[f]));
  assert.equal(r.reader.unread().missed, 9000);
  assert.ok(r.seeks < 2.6 * 18_000, `${r.seeks} seeks`);
});
