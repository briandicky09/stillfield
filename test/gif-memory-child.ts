// Child process for the GIF memory test: screen one file and report its own peak memory.
import { screen } from '../src/node/screen.ts';

const report = await screen(process.argv[2]);
console.log(JSON.stringify({ maxRSS: process.resourceUsage().maxRSS, frames: report.media.frames, verdict: report.verdict }));
