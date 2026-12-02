// What `npm start` runs. Loads .env if you have one, then starts the server.
// A missing .env is fine: the sample episode does not need any secret.
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from './app.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(root, '.env') });

start();
