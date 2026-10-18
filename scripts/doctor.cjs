'use strict';
require('dotenv').config();
const { validateConfig } = require('../server/broker.cjs');
try {
  if (+process.versions.node.split('.')[0] < 22) throw Error('Node.js 22 or newer is required.');
  const config = validateConfig(process.env);
  if (config.enabled) for (const name of ['REALTIME', 'LLM', 'VISION', 'STT', 'TTS']) {
    if (!process.env['INSPECTION_' + name + '_NICKNAME']?.trim()) throw Error('Set INSPECTION_' + name + '_NICKNAME on your account.');
  }
  console.log(config.enabled ? 'Configuration present. Live credentials/provider capability are NOT tested by doctor.' : 'Console ready; live AI broker disabled. Configure your account before starting an inspection.');
} catch (error) { console.error(error.message); process.exitCode = 1; }
