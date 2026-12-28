import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import { createBroker, validateConfig } from './broker.ts';

dotenv.config({ path: path.join(import.meta.dirname, '../.env') });

const config = validateConfig(process.env);
const broker = createBroker(config);
const root = path.resolve(import.meta.dirname, '../dist');

const PAGES = ['/', '/inspect', '/inspect/console'];
const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self)');
  const send = (status: number, data: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };

  try {
    const url = new URL(req.url ?? '/', config.origin);

    if (url.pathname === '/v1/custom-agents/rooms' && req.method === 'POST') {
      let text = '';
      for await (const chunk of req) {
        text += chunk;
        if (Buffer.byteLength(text) > 1024) return send(413, { message: 'Request too large.' });
      }
      let body: unknown;
      try { body = JSON.parse(text); } catch { return send(400, { message: 'Invalid JSON.' }); }
      const key = req.headers['idempotency-key'];
      const result = await broker({ origin: req.headers.origin, key: typeof key === 'string' ? key : undefined, body });
      return send(result.status, result.data);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { message: 'Method not allowed.' });
    if (url.pathname === '/healthz') return send(200, { ok: true, brokerEnabled: config.enabled });

    const requested = PAGES.includes(url.pathname) ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\//, '');
    const file = path.resolve(root, requested);
    const hidden = requested.split(/[\\/]/).some((part) => part.startsWith('.'));
    if (!file.startsWith(root + path.sep) || hidden || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return send(404, { message: 'Not found.' });
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch {
    if (!res.headersSent) send(500, { message: 'Unable to serve the request.' });
    else res.end();
  }
});

server.listen(config.port, '127.0.0.1', () => {
  console.log(`Inspection starter at ${config.origin}/inspect/console (loopback only)`);
});
