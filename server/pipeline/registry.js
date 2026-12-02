// The trusted-source list. A question is routed to one country and one topic,
// and we only read the outlets in that slice, plus the international fallback.
// Open-web search is not used unless OPEN_WEB_FALLBACK=true.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOPICS = ['general', 'politics', 'business', 'tech', 'science', 'sport', 'culture', 'local'];
const COUNTRIES = ['DE', 'NL', 'GB', 'INT'];

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../sources/registry.json');

export function loadRegistry() {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function domainAllowed(url, domains) {
  let host;
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return false; }
  return domains.some(domain => host === domain || host.endsWith('.' + domain));
}

export function allDomains(registry) {
  const domains = [];
  for (const slice of registry.slices || []) {
    for (const outlet of slice.outlets || []) domains.push(...(outlet.domains || []));
  }
  return [...new Set(domains)];
}

// Keyword backup for when the small model is unavailable. Hamburg wins over
// the listener's language, because "Hamburg" is a place, not a mood.
export function routeByKeywords(question, language) {
  const q = String(question || '').toLowerCase();
  let country = language === 'nl' ? 'NL' : language === 'de' ? 'DE' : 'GB';
  let region = null;
  let topic = 'general';
  if (/\b(niederlande|nederland|amsterdam|holland|dutch)\b/.test(q)) country = 'NL';
  if (/\b(britain|british|london|\buk\b|england)\b/.test(q)) country = 'GB';
  if (/\b(deutschland|berlin|german|germany)\b/.test(q)) country = 'DE';
  if (/hamburg/.test(q)) { country = 'DE'; region = 'Hamburg'; }
  if (/\b(sport|fussball|fußball|voetbal|football|soccer)\b/.test(q)) topic = 'sport';
  else if (/\b(wirtschaft|economy|business|boerse|börse|beurs)\b/.test(q)) topic = 'business';
  else if (/\b(tech|technologie|technology|ki\b|software)\b/.test(q)) topic = 'tech';
  else if (/\b(science|wissenschaft|wetenschap|forschung)\b/.test(q)) topic = 'science';
  else if (/\b(kultur|culture|cultuur)\b/.test(q)) topic = 'culture';
  else if (/\b(politik|politics|politiek)\b/.test(q)) topic = 'politics';
  if (region === 'Hamburg' && topic === 'general') topic = 'local';
  return { country, region, topic };
}

export function selectOutlets(registry, route) {
  const country = COUNTRIES.includes(route.country) ? route.country : 'DE';
  const topic = TOPICS.includes(route.topic) ? route.topic : 'general';
  const slices = (registry.slices || []).filter(slice => slice.country === country);
  const local = route.region && slices.find(slice => slice.topic === 'local' && slice.region === route.region && topic === 'local');
  const topical = slices.find(slice => slice.topic === topic && !slice.region);
  const general = slices.find(slice => slice.topic === 'general' && !slice.region);
  const intlTopic = (registry.slices || []).find(slice => slice.country === 'INT' && slice.topic === topic);
  const intl = intlTopic || (registry.slices || []).find(slice => slice.country === 'INT' && slice.topic === 'general');
  // One country slice, then international. International is extra, so a Hamburg
  // question can still mention a world story if the city feeds are thin.
  const chosen = [local || topical || general, intl].filter(Boolean);
  const outlets = [];
  const seen = new Set();
  for (const slice of chosen) {
    for (const outlet of slice.outlets || []) {
      if (outlet.feed_status !== 'ok' || !outlet.feeds?.length) continue;
      if (seen.has(outlet.name + outlet.feeds[0])) continue;
      seen.add(outlet.name + outlet.feeds[0]);
      outlets.push(outlet);
    }
  }
  return { outlets, slices: chosen.map(slice => ({ country: slice.country, region: slice.region || null, topic: slice.topic })) };
}

export function outletDomains(outlets) {
  return [...new Set(outlets.flatMap(outlet => outlet.domains || []))];
}

export { TOPICS, COUNTRIES };
