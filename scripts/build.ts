import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { build } from 'esbuild';

const root = path.join(import.meta.dirname, '..');
dotenv.config({ path: path.join(root, '.env') });

// Only these names from .env reach the browser: public nicknames and a model name, never keys.
const define: Record<string, string> = { 'process.env.NODE_ENV': '"production"', 'process.env': '{}', global: 'globalThis' };
for (const key of [
  'INSPECTION_REALTIME_NICKNAME', 'INSPECTION_REALTIME_MODEL', 'INSPECTION_LLM_NICKNAME',
  'INSPECTION_VISION_NICKNAME', 'INSPECTION_STT_NICKNAME', 'INSPECTION_TTS_NICKNAME',
]) {
  define[`process.env.${key}`] = JSON.stringify(process.env[key] || '');
}

const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MediaSFU inspection starter</title><link rel="stylesheet" href="/main.css"><style>body{margin:0;background:#060a13;color:#e8eef6;font-family:system-ui,sans-serif}</style></head><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>';

try {
  await build({
    absWorkingDir: root,
    entryPoints: ['src/main.tsx'],
    outdir: 'dist',
    bundle: true,
    minify: true,
    platform: 'browser',
    format: 'esm',
    splitting: true,
    jsx: 'automatic',
    loader: { '.png': 'file', '.svg': 'file', '.wasm': 'file' },
    define,
  });
  fs.writeFileSync(path.join(root, 'dist/index.html'), PAGE);
  console.log('Built inspection customer and console. No server secrets are bundled.');
} catch {
  process.exitCode = 1; // esbuild has already said what is wrong
}
