// Review experiments for stillfield PR 56 (read-only review; this file is not part of the pull request).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execSync } from 'node:child_process';
import { join } from 'node:path';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import omggif from 'omggif';
import { screen, fix, probe } from '../src/node/index.ts';
import { decodeGif } from '../src/core/gif.ts';
import { OUT, runCli } from './helpers.ts';

function ff(args: string[]): void {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `ffmpeg ${args.join(' ')}\n${r.stderr}`);
}

function audioTracks(file: string): string[] {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name,duration', '-of', 'json', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).streams.map((s: { codec_name: string; duration?: string }) => `${s.codec_name}@${Number(s.duration).toFixed(2)}s`);
}

function formatDuration(file: string): string {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return r.stdout.trim();
}

function makeGif(name: string, w: number, h: number, delaysCs: number[], loop?: number): string {
  const file = join(OUT, name);
  const bytes = new Uint8Array(1 << 22);
  const g = new omggif.GifWriter(bytes as unknown as number[], w, h, loop === undefined ? {} : { loop });
  for (const [i, d] of delaysCs.entries()) {
    g.addFrame(0, 0, w, h, new Array(w * h).fill(i % 2), { palette: [0, 0xffffff], delay: d });
  }
  writeFileSync(file, bytes.slice(0, g.end()));
  return file;
}

function noDurationMkv(name: string, seconds: number, fps = 20): string {
  const file = join(OUT, name);
  ff(['-f', 'lavfi', '-i', `color=black:s=64x64:r=${fps}:d=${seconds}`, '-c:v', 'libx264', '-live', '1', file]);
  assert.equal(probe(file).videoDuration, null, 'expected no stated duration');
  return file;
}

test('review: stated duration exactly at the limit is not marked cut', async () => {
  const file = join(OUT, 'rev-exact.mp4');
  ff(['-f', 'lavfi', '-i', 'color=black:s=64x64:r=20:d=2', '-c:v', 'libx264', file]);
  const info = probe(file);
  console.log('rev-exact: videoDuration =', info.videoDuration, 'stated frames =', info.frames);
  const r = await screen(file, { display: 'native', maxSeconds: 2 });
  console.log('rev-exact: screened frames =', r.media.frames, 'complete =', r.complete, 'reasons =', JSON.stringify(r.reasons.map((x) => x.code)));
});

test('review: no-duration file, limit at and before the last frame boundary', async () => {
  const file = noDurationMkv('rev-nodur3.mkv', 3);
  for (const cap of [3, 2.95, 2]) {
    const r = await screen(file, { display: 'native', maxSeconds: cap });
    console.log(`rev-nodur3 maxSeconds=${cap}: frames =`, r.media.frames, 'complete =', r.complete,
      JSON.stringify(r.reasons.map((x) => `${x.code}|${x.message}`)));
  }
});

test('review: cap stop is fast, keeps every frame before the limit, leaves no ffmpeg', async () => {
  const file = noDurationMkv('rev-long.mkv', 120);
  const t0 = Date.now();
  const r = await screen(file, { display: 'native', maxSeconds: 2 });
  const dt = Date.now() - t0;
  const left = execSync('pgrep -x ffmpeg || true').toString().trim();
  console.log('rev-long: took', dt, 'ms; frames =', r.media.frames, 'complete =', r.complete, '; leftover ffmpeg:', JSON.stringify(left));
  assert.ok(dt < 30000, 'cap stop took too long');
  assert.equal(left, '', 'ffmpeg process left behind');
  assert.equal(r.media.frames, 40);
});

test('review: fix with maxSeconds shorter than a no-duration file', async () => {
  const file = noDurationMkv('rev-fixcap.mkv', 3);
  const out = join(OUT, 'rev-fixcap.reduced.mp4');
  try {
    await fix(file, out, { display: 'native', maxSeconds: 2 });
    console.log('rev-fixcap: UNEXPECTED success, output exists =', existsSync(out));
  } catch (e) {
    console.log('rev-fixcap: refused with:', (e as Error).message);
  }
  const out2 = join(OUT, 'rev-fixcap2.reduced.mp4');
  const res = await fix(file, out2, { display: 'native', maxSeconds: 10 });
  console.log('rev-fixcap2 (limit above length): ok, after complete =', res.after.complete, 'frames =', res.before.media.frames);
});

test('review: fix accepts healthy rotated, VFR and alpha videos', async () => {
  const rot = join(OUT, 'rev-rotated.mp4');
  ff(['-f', 'lavfi', '-i', 'color=black:s=64x64:r=10:d=2', '-c:v', 'libx264', '-metadata:s:v:0', 'rotate=90', rot]);
  const rinfo = probe(rot);
  console.log('rev-rotated: probe rotation =', rinfo.rotation, 'shown size =', rinfo.width, 'x', rinfo.height);
  try {
    const res = await fix(rot, join(OUT, 'rev-rotated.reduced.mp4'), { display: 'native' });
    console.log('rev-rotated: fix OK, before frames =', res.before.media.frames, 'after complete =', res.after.complete);
  } catch (e) { console.log('rev-rotated: FIX REFUSED:', (e as Error).message); }

  const vfr = join(OUT, 'rev-vfr.mkv');
  ff(['-f', 'lavfi', '-i', 'color=red:s=64x64:r=5:d=2', '-f', 'lavfi', '-i', 'color=blue:s=64x64:r=30:d=2',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]', '-map', '[v]', '-c:v', 'libx264', '-fps_mode', 'vfr', vfr]);
  const vinfo = probe(vfr);
  console.log('rev-vfr: fps =', vinfo.fps, 'stated frames =', vinfo.frames, 'videoDuration =', vinfo.videoDuration);
  try {
    const res = await fix(vfr, join(OUT, 'rev-vfr.reduced.mp4'), { display: 'native' });
    console.log('rev-vfr: fix OK, timingWarning =', res.timingWarning, 'after complete =', res.after.complete,
      'written duration =', formatDuration(join(OUT, 'rev-vfr.reduced.mp4')));
  } catch (e) { console.log('rev-vfr: FIX REFUSED:', (e as Error).message); }

  const alp = join(OUT, 'rev-alpha.webm');
  ff(['-f', 'lavfi', '-i', 'color=red:s=64x64:r=10:d=2,format=rgba', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', alp]);
  const ainfo = probe(alp);
  console.log('rev-alpha: codec =', ainfo.codec, 'alpha =', ainfo.alpha);
  try {
    const res = await fix(alp, join(OUT, 'rev-alpha.reduced.mp4'), { display: 'native' });
    console.log('rev-alpha: fix OK, after complete =', res.after.complete);
  } catch (e) { console.log('rev-alpha: FIX REFUSED:', (e as Error).message); }
});

test('review: --fix GIF odd size, play once, loop forever, zero delays, very long delay, two frames', () => {
  const cases: [string, number, number, number[], number?][] = [
    ['rev-odd.gif', 101, 57, [10, 20, 30], 0],
    ['rev-once.gif', 16, 16, [10, 20, 30], undefined],
    ['rev-zero.gif', 16, 16, [0, 1, 50], 1],
    ['rev-longdelay.gif', 16, 16, [10, 65535, 10], 0],
    ['rev-two.gif', 16, 16, [5, 5], undefined],
  ];
  for (const [name, w, h, delays, loop] of cases) {
    const input = makeGif(name, w, h, delays, loop);
    const out = join(OUT, name.replace('.gif', '.reduced.gif'));
    const r = runCli([input, '--fix', '--fix-out', out, '--json']);
    const Gin = decodeGif(new Uint8Array(readFileSync(input)));
    console.log(`${name} in: ${Gin.width}x${Gin.height} delays=${JSON.stringify(Gin.delays)} loopCount=${Gin.loopCount} rawTotal=${delays.reduce((a, b) => a + b, 0) / 100}s`);
    console.log(`${name}: exit = ${r.code}`, r.code === 0 ? '' : r.stderr.slice(-400));
    if (r.code === 0) {
      const g = decodeGif(new Uint8Array(readFileSync(out)));
      console.log(`${name} out: ${g.width}x${g.height} frames=${g.frames.length} delays=${JSON.stringify(g.delays)} loopCount=${g.loopCount} ffprobeDuration=${formatDuration(out)}`);
    }
  }
});

test('review: --fix with two or three soundtracks of different kinds', () => {
  const swap = join(OUT, 'rev-swap.mov');
  ff(['-f', 'lavfi', '-i', 'color=s=64x64:r=10:d=2', '-f', 'lavfi', '-i', 'sine=f=440:d=2', '-f', 'lavfi', '-i', 'sine=f=880:r=8000:d=2',
    '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-c:a:0', 'pcm_alaw', '-c:a:1', 'aac', swap]);
  let r = runCli([swap, '--display', 'native', '--fix', '--fix-out', join(OUT, 'rev-swap.reduced.mp4'), '--json']);
  console.log('rev-swap (alaw first, aac second): exit =', r.code, r.code === 0 ? JSON.stringify(audioTracks(join(OUT, 'rev-swap.reduced.mp4'))) : r.stderr.slice(-400));

  const two = join(OUT, 'rev-twoaud.mkv');
  ff(['-f', 'lavfi', '-i', 'color=s=64x64:r=10:d=2', '-f', 'lavfi', '-i', 'sine=f=440:d=2', '-f', 'lavfi', '-i', 'sine=f=880:d=2',
    '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-c:a:0', 'aac', '-c:a:1', 'libvorbis', two]);
  r = runCli([two, '--display', 'native', '--fix', '--fix-out', join(OUT, 'rev-twoaud.reduced.mp4'), '--json']);
  console.log('rev-twoaud (aac + vorbis in mkv): exit =', r.code, r.code === 0 ? JSON.stringify(audioTracks(join(OUT, 'rev-twoaud.reduced.mp4'))) : r.stderr.slice(-400));

  const three = join(OUT, 'rev-three.mov');
  ff(['-f', 'lavfi', '-i', 'color=s=64x64:r=10:d=2', '-f', 'lavfi', '-i', 'sine=f=440:d=2', '-f', 'lavfi', '-i', 'sine=f=880:d=2', '-f', 'lavfi', '-i', 'sine=f=220:d=2',
    '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:a', '-c:v', 'libx264', '-c:a:0', 'aac', '-c:a:1', 'libmp3lame', '-c:a:2', 'pcm_alaw', three]);
  r = runCli([three, '--display', 'native', '--fix', '--fix-out', join(OUT, 'rev-three.reduced.mp4'), '--json']);
  console.log('rev-three (aac + mp3 + alaw): exit =', r.code, r.code === 0 ? JSON.stringify(audioTracks(join(OUT, 'rev-three.reduced.mp4'))) : r.stderr.slice(-400));

  const vfr = join(OUT, 'rev-vfra.mkv');
  ff(['-f', 'lavfi', '-i', 'color=red:s=64x64:r=5:d=2', '-f', 'lavfi', '-i', 'color=blue:s=64x64:r=30:d=2',
    '-f', 'lavfi', '-i', 'sine=f=440:d=4', '-f', 'lavfi', '-i', 'sine=f=880:r=8000:d=4',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]', '-map', '[v]', '-map', '2:a', '-map', '3:a',
    '-c:v', 'libx264', '-fps_mode', 'vfr', '-c:a:0', 'aac', '-c:a:1', 'pcm_alaw', vfr]);
  r = runCli([vfr, '--display', 'native', '--fix', '--fix-out', join(OUT, 'rev-vfra.reduced.mp4'), '--json']);
  console.log('rev-vfra (VFR + aac + alaw, timed encode): exit =', r.code, r.code === 0
    ? JSON.stringify({ audio: audioTracks(join(OUT, 'rev-vfra.reduced.mp4')), duration: formatDuration(join(OUT, 'rev-vfra.reduced.mp4')) })
    : r.stderr.slice(-400));
});
