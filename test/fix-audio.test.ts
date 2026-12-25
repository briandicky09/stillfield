import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { OUT, runCli } from './helpers.ts';

test('--fix keeps AAC and converts the second A-law soundtrack of a MOV to AAC', () => {
  const input = join(OUT, 'two-soundtracks.mov');
  const output = join(OUT, 'two-soundtracks.reduced.mp4');
  const made = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=s=64x64:r=10:d=2',
    '-f', 'lavfi', '-i', 'sine=f=440:d=2', '-f', 'lavfi', '-i', 'sine=f=880:r=8000:d=2',
    '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-c:a:0', 'aac', '-c:a:1', 'pcm_alaw', input],
  { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const run = runCli([input, '--display', 'native', '--fix', '--fix-out', output, '--json']);
  assert.equal(run.code, 0, run.stderr);
  const audio = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name,duration',
    '-of', 'json', output], { encoding: 'utf8' });
  assert.equal(audio.status, 0, audio.stderr);
  const tracks = JSON.parse(audio.stdout).streams;
  assert.deepEqual(tracks.map((s: { codec_name: string }) => s.codec_name), ['aac', 'aac']);
  for (const track of tracks) assert.ok(Math.abs(Number(track.duration) - 2) < 0.05);
});
