// What `npm start` runs. Loads .env if you have one, then starts the server.
// A missing .env is fine: the sample episode does not need any secret.
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from './app.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(root, '.env') });
for (const name of ['OPENAI_API_KEY', 'ELEVENLABS_API_KEY']) {
  if (process.env[name]) process.env[name] = process.env[name].trim().replace(/^['"]|['"]$/g, '');
}

const { hasModelKeys } = await import('./pipeline/episode.js');
console.log(hasModelKeys()
  ? 'Real briefings: on. Start briefing will read the news and use your API keys.'
  : 'Real briefings: off. The server cannot see both API keys in .env, so the button is blocked.');

start();
