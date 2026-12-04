import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { viteStaticCopy } from 'vite-plugin-static-copy';

const modelManifest = new URL('./public/models/manifest.json', import.meta.url);
const { file: modelFile } = JSON.parse(readFileSync(modelManifest, 'utf8'));

export default defineConfig(({ command }) => ({
  root: 'gomoku',
  base: './',
  // Runtime binaries live on COS. Also ship the versioned model as a same-origin fallback.
  publicDir: command === 'serve' ? 'public' : false,
  plugins: [viteStaticCopy({ targets: [
    { src: fileURLToPath(new URL('./public/ort/[^.]*.js', import.meta.url)), dest: 'ort' },
    { src: fileURLToPath(new URL('./public/ort/[^.]*.json', import.meta.url)), dest: 'ort' },
    { src: fileURLToPath(new URL(modelFile, modelManifest)), dest: 'models' },
    { src: fileURLToPath(modelManifest), dest: 'models' },
    { src: fileURLToPath(new URL('./public/licenses/[^.]*', import.meta.url)), dest: 'licenses' },
  ] })],
  worker: { format: 'es' },
  build: {
    outDir: '../dist/五子棋',
    emptyOutDir: true,
    target: 'es2022',
  },
}));
