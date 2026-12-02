// Rebuilds reference/clips.json from the starter's sample clips. Needs ffmpeg.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const width = 16, height = 9;
const clips = [1, 2, 3, 4].map((n) => ({
  clip: n,
  frames: execFileSync('ffmpeg', ['-v', 'error', '-i', `../video/samples/sample-${n}.mp4`, '-vf', `fps=2,scale=${width}:${height}:flags=area,format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 }).toString('base64'),
}));
writeFileSync('reference/clips.json', JSON.stringify({ width, height, clips }));
console.log(clips.map((c) => `clip ${c.clip}: ${Buffer.from(c.frames, 'base64').length / (width * height)} frames`).join('\n'));
