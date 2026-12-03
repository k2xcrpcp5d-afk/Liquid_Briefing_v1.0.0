// When the country shelf is too thin for the length the listener asked for,
// the scout opens a topic shelf (space, ai, crypto, climate) before it lets
// the model suggest anything. A suggestion is kept only when its domain is on
// sources/trusted-domains.json and the feed actually returns stories.
// Suggested domains are not downloaded until they pass both checks.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { proposeSources } from './openai.js';
import { parseFeed } from './rss.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../sources');

export function loadTopicShelves() {
  const dir = path.join(root, 'topics');
  return fs.readdirSync(dir)
    .filter(name => name.endsWith('.json'))
    .sort()
    .map(name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')))
    .map(shelf => ({
      ...shelf,
      outlets: (shelf.outlets || []).filter(outlet => outlet.feed_status === 'ok' && outlet.feeds?.length),
    }));
}

export function loadTrustedDomains() {
  const file = JSON.parse(fs.readFileSync(path.join(root, 'trusted-domains.json'), 'utf8'));
  return new Set((file.domains || []).map(domain => domain.toLowerCase().replace(/^www\./, '')));
}

function scoreShelf(question, shelf) {
  const q = String(question || '');
  let score = 0;
  for (const keyword of shelf.keywords || []) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(q)) score += keyword.includes(' ') ? 2 : 1;
  }
  return score;
}

// A clear keyword winner is used as-is. A tie, or no match, goes to the model.
export function textMatchesShelf(text, shelf) {
  if (!shelf) return true;
  return (shelf.keywords || []).some(keyword => {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(text || '');
  });
}

export function matchTopicShelf(question, shelves) {
  const ranked = shelves
    .map(shelf => ({ shelf, score: scoreShelf(question, shelf) }))
    .filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) return { shelf: null, ambiguous: false };
  if (ranked.length > 1 && ranked[0].score === ranked[1].score) {
    return { shelf: null, ambiguous: true, tied: [ranked[0].shelf.id, ranked[1].shelf.id] };
  }
  return { shelf: ranked[0].shelf, ambiguous: false };
}

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return ''; }
}

function trustedHost(host, trusted) {
  return [...trusted].some(domain => host === domain || host.endsWith('.' + domain));
}

function hostsOf(outlet) {
  const listed = [...(outlet.domains || [])];
  if (outlet.domain) listed.push(outlet.domain);
  const fromHome = hostOf(outlet.homepage);
  if (fromHome) listed.push(fromHome);
  return [...new Set(listed.map(domain => String(domain).toLowerCase().replace(/^www\./, '')).filter(Boolean))];
}

export async function defaultProbe(url, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': 'LiquidBriefing/0.1' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return false;
    return parseFeed(await response.text(), 'probe').length > 0;
  } catch {
    return false;
  }
}

// Model proposals only. Curated shelves are already checked and skip this.
export async function acceptProposed(outlets, { trusted, probe }) {
  const accepted = [];
  const rejected = [];
  const list = Array.isArray(outlets) ? outlets : [];
  for (const outlet of list.slice(5)) {
    rejected.push({ name: outlet.name || outlet.homepage || 'unnamed', reason: 'only five outlets are considered' });
  }
  for (const outlet of list.slice(0, 5)) {
    const hosts = hostsOf(outlet);
    const name = outlet.name || hosts[0] || 'unnamed';
    if (!hosts.length || !hosts.every(host => trustedHost(host, trusted))) {
      rejected.push({ name, domain: hosts[0] || null, reason: 'domain is not on the trust list' });
      continue;
    }
    const feed = (outlet.feeds || [])[0];
    if (!feed || !feed.startsWith('https://') || !trustedHost(hostOf(feed), trusted)) {
      rejected.push({ name, domain: hosts[0], reason: 'feed is missing or not on a trusted domain' });
      continue;
    }
    const readable = await probe(feed);
    if (!readable) {
      rejected.push({ name, domain: hosts[0], reason: 'feed did not return stories' });
      continue;
    }
    accepted.push({
      name,
      homepage: outlet.homepage || `https://${hosts[0]}`,
      feeds: [feed],
      language: outlet.language || 'en',
      why: outlet.why || 'Proposed for this question and present on the trust list.',
      paywalled: Boolean(outlet.paywalled),
      feed_status: 'ok',
      domains: hosts,
    });
  }
  return { accepted, rejected };
}

function shelfLog(shelf, decidedBy) {
  return {
    triggered: true,
    reason: 'the country shelf did not have enough checked facts for the length',
    decided_by: decidedBy,
    shelf: shelf.id,
    accepted: shelf.outlets.map(outlet => outlet.name),
    rejected: [],
    skipped: shelf.unavailable || [],
  };
}

export async function scoutSources({ question, apiKey, probe }) {
  const shelves = loadTopicShelves();
  const match = matchTopicShelf(question, shelves);
  if (match.shelf) {
    return { outlets: match.shelf.outlets, log: shelfLog(match.shelf, 'curated-shelf') };
  }
  const trusted = loadTrustedDomains();
  let proposed = { shelf_id: null, outlets: [] };
  try { proposed = await proposeSources(apiKey, question, shelves); }
  catch { proposed = { shelf_id: null, outlets: [] }; }
  const chosen = shelves.find(shelf => shelf.id === proposed.shelf_id);
  if (chosen) {
    return { outlets: chosen.outlets, log: shelfLog(chosen, 'model-shelf') };
  }
  const { accepted, rejected } = await acceptProposed(proposed.outlets, {
    trusted,
    probe: probe || defaultProbe,
  });
  return {
    outlets: accepted,
    log: {
      triggered: true,
      reason: 'the country shelf did not have enough checked facts for the length',
      decided_by: accepted.length ? 'model-proposed' : 'none',
      shelf: null,
      ambiguous: match.ambiguous ? match.tied : null,
      accepted: accepted.map(outlet => outlet.name),
      rejected,
      skipped: [],
    },
  };
}
