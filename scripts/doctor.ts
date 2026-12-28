import dotenv from 'dotenv';
import { validateConfig } from '../server/broker.ts';

dotenv.config();

try {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 18)) throw Error('Node.js 22.18 or newer is required.');
  const config = validateConfig(process.env);
  if (config.enabled) {
    for (const name of ['REALTIME', 'LLM', 'VISION', 'STT', 'TTS']) {
      if (!process.env[`INSPECTION_${name}_NICKNAME`]?.trim()) throw Error(`Set INSPECTION_${name}_NICKNAME on your account.`);
    }
  }
  console.log(config.enabled
    ? 'Configuration present. Live credentials/provider capability are NOT tested by doctor.'
    : 'Console ready; live AI broker disabled. Configure your account before starting an inspection.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
