// The episode the button plays until week 3 fetches real news.
// It is fictional, and the page says so. No model and no voice service is called.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { article, sampleTranscript } from '../checker/fixture.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const mp3Path = path.join(here, 'sample', 'sample.mp3');

export function sampleResult(listenerName = 'Ada') {
  return {
    run_id: 'sample',
    version: 'sample',
    profile: {
      listener_name: listenerName,
      duration_seconds: 60,
      language: 'en',
      character: { id: 'pip', name: 'Pip' },
    },
    planner: {
      interpretation: 'A saved sample about the fictional country of Norland. Real questions start in week 3.',
      better_character: null,
      short_reason: null,
    },
    script_checks: { short_note: null, mode: 'sample' },
    transcript: sampleTranscript.map(line => ({
      ...line,
      text: line.text.replace('Ada', listenerName || 'Ada'),
    })),
    disclosure: `Sample only. The figure comes from a made-up article at ${article.publication}.`,
    audio_available: fs.existsSync(mp3Path),
  };
}

export function sampleAudio() {
  return fs.readFileSync(mp3Path);
}

export { mp3Path };
