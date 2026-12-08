import { cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const frontendRoot = fileURLToPath(new URL('../', import.meta.url));
const outputDirectory = path.join(frontendRoot, 'public', 'ffmpeg');
const files = [
  ['@ffmpeg/core-mt/dist/esm/ffmpeg-core.js', 'ffmpeg-core.js'],
  ['@ffmpeg/core-mt/dist/esm/ffmpeg-core.wasm', 'ffmpeg-core.wasm'],
  ['@ffmpeg/core-mt/dist/esm/ffmpeg-core.worker.js', 'ffmpeg-core.worker.js'],
  ['@ffmpeg/ffmpeg/dist/esm/worker.js', 'ffmpeg-class-worker.js'],
  ['@ffmpeg/ffmpeg/dist/esm/const.js', 'const.js'],
  ['@ffmpeg/ffmpeg/dist/esm/errors.js', 'errors.js'],
];

rmSync(outputDirectory, { recursive: true, force: true });
mkdirSync(outputDirectory, { recursive: true });

for (const [source, destination] of files) {
  cpSync(
    path.join(frontendRoot, 'node_modules', source),
    path.join(outputDirectory, destination),
  );
}
