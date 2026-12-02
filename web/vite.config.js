import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The Express server is what you actually run (`npm start`).
// This file tells Vite that the page lives in this folder and the packed files go in dist/.
const here = path.dirname(fileURLToPath(import.meta.url));
export default defineConfig({
  root: here,
  build: {
    outDir: path.join(here, '..', 'dist'),
    emptyOutDir: true,
  },
});
