'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const {validateConfig, createBroker} = require('./broker.cjs');
const config = validateConfig(process.env);
const broker = createBroker(config);
const root = path.resolve(__dirname, '../dist');
http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self)');
  const send = (status, data) => { res.writeHead(status, {'Content-Type':'application/json'}); res.end(JSON.stringify(data)); };
  try {
    const url = new URL(req.url, config.origin);
    if (url.pathname === '/v1/custom-agents/rooms' && req.method === 'POST') {
      let text = '';
      for await (const chunk of req) { text += chunk; if (Buffer.byteLength(text) > 1024) return send(413, {message:'Request too large.'}); }
      let body;
      try { body = JSON.parse(text); } catch (_) { return send(400, {message:'Invalid JSON.'}); }
      const result = await broker({origin:req.headers.origin, key:req.headers['idempotency-key'], body});
      return send(result.status, result.data);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, {message:'Method not allowed.'});
    if (url.pathname === '/healthz') return send(200, {ok:true, brokerEnabled:config.enabled});
    const entry = ['/', '/inspect', '/inspect/console'].includes(url.pathname);
    const requested = entry ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\//, '');
    const file = path.resolve(root, requested);
    if (!file.startsWith(root + path.sep) || requested.split(/[\\/]/).some(p => p.startsWith('.')) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, {message:'Not found.'});
    const mime = {'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'};
    res.writeHead(200, {'Content-Type': mime[path.extname(file)] || 'application/octet-stream'});
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch (_) { if (!res.headersSent) send(500, {message:'Unable to serve the request.'}); else res.end(); }
}).listen(config.port, '127.0.0.1', () => console.log('Inspection starter at ' + config.origin + '/inspect/console (loopback only)'));
