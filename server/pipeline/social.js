// Posts on X from official accounts (rework R4). This stays off unless
// SOCIAL_SOURCES=true and X_BEARER_TOKEN is set, because the X API is paid.
//
// Which accounts: the vetted outlets in sources/outlets.json that the question
// names and that speak for themselves (official bodies, companies, science),
// through the X handles the list gives them, plus a few extra accounts for
// topics that do not name them (OFFICIAL_ACCOUNTS). All of them are asked in
// one request, which starts with the feeds and has its own budget.
//
// A post from a listed handle passes the door (checker/trust.js) as listed. A
// post from any other account goes to the AI source judge, like any unlisted
// outlet. Either way a post is never a fact we checked: the gate keeps a line
// about it only when the line says whose post it is ("SpaceX says...", "Elon
// Musk posted...").

import { loadOutlets } from './outlets.js';
import { unescapeEntities } from './rss.js';

export const SOCIAL_BUDGET_MS = 3000;
export const MAX_ACCOUNTS = 4;
// The writer gets at most this many posts, on top of the articles.
export const MAX_POSTS = 2;
// Outlets whose posts are their own news. A news outlet's posts are its
// headlines, and its feed and Google News already give those.
const SPEAKS_FOR_ITSELF = new Set(['official', 'company', 'science']);

// Extra accounts, for questions that do not name them. @elonmusk is on no list,
// so the source judge decides about his posts.
export const OFFICIAL_ACCOUNTS = [
  { handle: 'SpaceX', name: 'SpaceX', words: /\b(spacex|starship|falcon)\b/ },
  { handle: 'elonmusk', name: 'Elon Musk', words: /\b(elon|musk)\b/ },
];

export function socialEnabled(env = process.env) {
  return env.SOCIAL_SOURCES === 'true' && Boolean(env.X_BEARER_TOKEN);
}

function wholeWord(haystack, phrase) {
  const needle = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${needle}($|[^\\p{L}\\p{N}])`, 'u').test(haystack);
}

// The phrase as a whole word, in any case. A short one (ESA, UN, ecb) only as
// written or in capitals, so "un" in Dutch or "mit" in German does not count.
function namedIn(question, phrase) {
  const text = String(phrase || '').trim();
  if (text.length < 2) return false;
  if (text.length < 4) return wholeWord(question, text) || wholeWord(question, text.toUpperCase());
  return wholeWord(question.toLowerCase(), text.toLowerCase());
}

// The X accounts worth reading for a question, at most MAX_ACCOUNTS, listed
// ones first: [{ handle, name, listed }].
export function accountsFor(question, outlets = loadOutlets()) {
  const q = String(question || '');
  const chosen = new Map();
  const add = (handle, name, listed) => {
    const key = handle.toLowerCase();
    if (!chosen.has(key)) chosen.set(key, { handle, name, listed });
  };
  for (const outlet of outlets) {
    if (!SPEAKS_FOR_ITSELF.has(outlet.type) || !Array.isArray(outlet.x_handles) || !outlet.x_handles.length) continue;
    const plainName = String(outlet.name || '').replace(/\s*\([^)]*\)\s*$/, '');
    if ([outlet.name, plainName, ...outlet.x_handles].some(phrase => namedIn(q, phrase))) add(outlet.x_handles[0], plainName, true);
  }
  const lower = q.toLowerCase();
  const listed = new Map(outlets.flatMap(outlet => (outlet.x_handles || []).map(handle => [handle.toLowerCase(), outlet])));
  for (const account of OFFICIAL_ACCOUNTS) {
    if (!account.words.test(lower)) continue;
    const outlet = listed.get(account.handle.toLowerCase());
    add(account.handle, outlet ? String(outlet.name).replace(/\s*\([^)]*\)\s*$/, '') : account.name, Boolean(outlet));
  }
  return [...chosen.values()].sort((a, b) => Number(b.listed) - Number(a.listed)).slice(0, MAX_ACCOUNTS);
}

// Both the name and a speaking verb are required. "The rocket landed" fails.
export function socialLineAttributes(text, account) {
  const n = String(text || '').toLowerCase();
  const tokens = String(account || '').toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length >= 3);
  if (!tokens.length || !tokens.every(word => n.includes(word))) return false;
  return /\b(says|said|posted|wrote|tweeted|announced|claimed)\b/.test(n);
}

// A post's own words: no links (their letters and digits are not part of what
// it says), and &amp; as &.
function postText(raw) {
  return unescapeEntities(String(raw || '')).replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
}

// The latest original posts (no reposts, no replies) of the accounts the
// question calls for, in one request to the X API, cancelled after timeoutMs.
// Returns items shaped like feed items, with source_kind 'social'. Never throws.
export async function fetchOfficialPosts(question, fetchImpl = fetch, { timeoutMs = SOCIAL_BUDGET_MS, outlets, env = process.env } = {}) {
  if (!socialEnabled(env)) return [];
  const accounts = accountsFor(question, outlets);
  if (!accounts.length) return [];
  const query = `(${accounts.map(account => `from:${account.handle}`).join(' OR ')}) -is:retweet -is:reply`;
  const url = `https://api.x.com/2/tweets/search/recent?query=${encodeURIComponent(query)}&max_results=10&tweet.fields=created_at,lang,author_id&expansions=author_id&user.fields=username,name`;
  try {
    const response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${env.X_BEARER_TOKEN}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return [];
    const data = await response.json();
    const users = new Map(((data.includes && data.includes.users) || []).map(user => [user.id, user]));
    const byHandle = new Map(accounts.map(account => [account.handle.toLowerCase(), account]));
    const posts = [];
    for (const tweet of data.data || []) {
      const user = users.get(tweet.author_id);
      // Whose post it is. With one account asked, it can only be that one.
      const account = user ? byHandle.get(String(user.username || '').toLowerCase()) : (accounts.length === 1 ? accounts[0] : null);
      if (!account || !/^\d+$/.test(String(tweet.id || ''))) continue;
      const text = postText(tweet.text);
      if (text.length < 40) continue;
      const time = Date.parse(tweet.created_at || '');
      posts.push({
        title: `${account.name} posted`,
        permalink: `https://x.com/${account.handle}/status/${tweet.id}`,
        publication: account.name,
        account: account.name,
        source_kind: 'social',
        text_content: text,
        language: /^[a-z]{2}$/.test(String(tweet.lang || '')) ? tweet.lang : 'en',
        published: Number.isFinite(time) ? new Date(time).toISOString() : null,
      });
    }
    return posts;
  } catch {
    // Too slow, or X is down. The episode still has its articles.
    return [];
  }
}
