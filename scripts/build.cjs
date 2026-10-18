'use strict';
const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const names = ['REALTIME', 'LLM', 'VISION', 'STT', 'TTS'];
const define = { 'process.env.NODE_ENV': '"production"', 'process.env': '{}', global: 'globalThis' };
for (const name of names) {
  const key = 'INSPECTION_' + name + '_NICKNAME';
  define['process.env.' + key] = JSON.stringify(process.env[key] || '');
}
require('esbuild').build({
  absWorkingDir: path.join(__dirname, '..'), entryPoints: ['src/main.jsx'], outdir: 'dist',
  bundle: true, minify: true, platform: 'browser', format: 'esm', splitting: true,
  loader: { '.js': 'jsx', '.png': 'file', '.svg': 'file', '.wasm': 'file' }, define,
}).then(() => {
  fs.writeFileSync(path.join(__dirname, '../dist/index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MediaSFU inspection starter</title><link rel="stylesheet" href="/main.css"><style>body{margin:0;background:#060a13;color:#e8eef6;font-family:system-ui,sans-serif}</style></head><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>');
  console.log('Built inspection customer and console. No server secrets are bundled.');
}).catch(() => { process.exitCode = 1; });
