// Assembles one HTML file from web/parts for the public GitHub Pages site.
// The local app does not use this file. Vite loads the parts itself (web/src/main.js).
// Usage: node web/build_page.js web/config.site.json index.html
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const P = f => fs.readFileSync(path.join(dir, 'parts', f), 'utf8');
let cfg = { supabase_url: '__SUPABASE_URL__', supabase_anon_key: '__SUPABASE_ANON_KEY__', api_base: '__API_BASE__', job_api: 'n8n' };
const cfgFile = process.argv[2] || path.join(dir, 'config.json');
if (fs.existsSync(cfgFile)) cfg = { ...cfg, ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')) };
const app = P('app.js')
  .replace('/*__I18N__*/', () => P('i18n.js'))
  .replace('/*__DEWEY__*/', () => P('dewey.js'))
  .replace('__SUPABASE_URL__', cfg.supabase_url.replace(/\/$/, ''))
  .replace('__SUPABASE_ANON_KEY__', cfg.supabase_anon_key)
  .replace('__JOB_API__', cfg.job_api || 'n8n')
  .replace("'__API_BASE__'", JSON.stringify(cfg.api_base));
const html = P('page.tpl.html')
  .replace('/*__CSS__*/', () => P('base.css') + P('extra.css'))
  .replace('<!--__BODY__-->', () => P('body.html'))
  .replace('/*__APP__*/', () => P('liquid-crew.js') + '\n' + app);
if (html.includes('{{')) throw new Error('page must not contain {{ (n8n expression syntax)');
const out = process.argv[3] || path.join(dir, 'app.html');
fs.writeFileSync(out, html);
console.log('wrote', out, html.length, 'chars');
