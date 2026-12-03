// Vite loads the existing page.
// The listener page was written as one long script (the host drawings, the
// translations, and the behaviour all share the same names). Vite wants
// separate files, so this file glues those pieces together and fills in the
// blanks from .env. Nothing here talks to OpenAI or ElevenLabs.
import body from '../parts/body.html?raw';
import base from '../parts/base.css?raw';
import extra from '../parts/extra.css?raw';
import crew from '../parts/liquid-crew.js?raw';
import i18n from '../parts/i18n.js?raw';
import dewey from '../parts/dewey.js?raw';
import app from '../parts/app.js?raw';

const style = document.createElement('style');
style.textContent = base + '\n' + extra;
document.head.appendChild(style);
document.body.insertAdjacentHTML('afterbegin', body);

// The hackathon project. These two values are public by design (they are already
// in the GitHub Pages page). A listener still only sees their own rows.
// If .env leaves the Supabase lines empty, login uses this project.
const DEFAULT_SUPABASE_URL = 'https://vceblqjzqcfkqzzvehps.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_bpH24kOPE1aSiS389x5Oqw_tHQNYYmr';
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY;
const source = app
  .replace('/*__I18N__*/', () => i18n)
  .replace('/*__DEWEY__*/', () => dewey)
  .replace("'__SUPABASE_URL__'", () => JSON.stringify(supabaseUrl))
  .replace("'__SUPABASE_ANON_KEY__'", () => JSON.stringify(supabaseKey))
  .replace("'__API_BASE__'", '""')
  .replace('__JOB_API__', 'server');

// One program, run after the HTML exists, so getElementById can find the buttons.
new Function(crew + '\n' + source)();
