// Read feeds from the trusted registry. Full article pages are fetched only
// when fetchIfAllowed says the domain is on the list for this question.

import { domainAllowed } from './registry.js';

const networkFetch = globalThis.fetch;
const FEED_TTL_MS = 3 * 60 * 1000;
const FEED_CACHE = new Map();
export const FETCH_TIMEOUT_MS = 3500;

export function clearFeedCache() {
  FEED_CACHE.clear();
}

export const FEEDS = [
  { url: 'https://www.ndr.de/nachrichten/hamburg/index-rss.xml', publication: 'NDR Hamburg' },
  { url: 'https://www.tagesschau.de/xml/rss2/', publication: 'tagesschau' },
  { url: 'https://feeds.bbci.co.uk/news/rss.xml', publication: 'BBC' },
];

const SKIP = new Set('the and for with from that this what news there about today heute eine einer einem der die das und ist sind sind was gibt gibt es over into your you'.split(' '));

function decode(raw) {
  const inner = String(raw || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return inner
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function field(block, name) {
  const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return match ? decode(match[1]) : '';
}

function entryLink(block) {
  const href = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  return href ? decode(href[1]) : '';
}

// RSS uses <item>. Atom (The Verge, for example) uses <entry> and a link href.
export function parseFeed(xml, publication) {
  const items = [];
  const re = /<item\b[\s\S]*?<\/item>|<entry\b[\s\S]*?<\/entry>/gi;
  let match;
  while ((match = re.exec(xml))) {
    const block = match[0];
    const title = field(block, 'title');
    let link = field(block, 'link');
    if (!/^https?:/i.test(link)) link = entryLink(block) || link;
    const summary = field(block, 'content:encoded') || field(block, 'description') || field(block, 'summary') || field(block, 'content');
    if (!title || !link || summary.length < 40) continue;
    items.push({
      title,
      permalink: link,
      publication,
      text_content: `${title}. ${summary}`.slice(0, 12000),
      language: publication === 'BBC' ? 'en' : 'de',
    });
  }
  return items;
}

function words(text) {
  return String(text || '').toLowerCase().split(/[^a-z0-9äöüß]+/).filter(word => word.length > 3 && !SKIP.has(word));
}

export function pickArticles(items, question, limit = 4) {
  const wanted = new Set(words(question));
  const ranked = items.map(item => {
    const have = words(`${item.title} ${item.text_content}`);
    let score = 0;
    for (const word of have) if (wanted.has(word)) score += 1;
    return { item, score };
  });
  ranked.sort((a, b) => b.score - a.score);
  const chosen = wanted.size ? ranked.filter(row => row.score > 0) : ranked;
  return chosen.slice(0, limit).map(row => row.item);
}

export function searchUrl(query, language) {
  const hl = language === 'de' ? 'de' : language === 'nl' ? 'nl' : 'en';
  const gl = language === 'de' ? 'DE' : language === 'nl' ? 'NL' : 'US';
  return `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${hl}&gl=${gl}&ceid=${gl}:${hl}`;
}

export function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Returns '' without calling the network when the page is not on an allowed domain.
export async function fetchIfAllowed(url, domains, fetchImpl = fetch) {
  if (!domainAllowed(url, domains)) return '';
  return readPage(url, fetchImpl);
}

export async function readPage(url, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LiquidBriefing/0.1)' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return '';
    const raw = await response.text();
    if (raw.includes('<item') || raw.includes('<rss')) return '';
    return htmlToText(raw).slice(0, 8000);
  } catch {
    return '';
  }
}

export async function loadSearch(query, language, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(searchUrl(query, language), { headers: { 'User-Agent': 'LiquidBriefing/0.1' } });
    if (!response.ok) return [];
    return parseFeed(await response.text(), 'Web').map(item => {
      const parts = item.title.split(' - ');
      if (parts.length > 1) item.publication = parts[parts.length - 1].trim();
      item.language = language === 'en' ? 'en' : 'de';
      return item;
    });
  } catch {
    return [];
  }
}

// feedUrls + outlet: read only that outlet. With no arguments, the three
// original feeds are used by older tests.
async function readOneFeed(feed, fetchImpl) {
  // Tests replace fetch, so they must not reuse a previous test's stories.
  const useCache = fetchImpl === networkFetch && !process.env.NODE_TEST_CONTEXT;
  const hit = useCache && FEED_CACHE.get(feed.url);
  if (hit && Date.now() - hit.at < FEED_TTL_MS) return hit.items;
  try {
    const response = await fetchImpl(feed.url, {
      headers: { 'User-Agent': 'LiquidBriefing/0.1' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return [];
    const items = parseFeed(await response.text(), feed.publication).map(item => ({ ...item, language: feed.language }));
    if (useCache) FEED_CACHE.set(feed.url, { at: Date.now(), items });
    return items;
  } catch {
    return [];
  }
}

export async function loadFeeds(fetchImpl = fetch, feedUrls = null, outlet = null) {
  const jobs = feedUrls
    ? feedUrls.map(url => ({ url, publication: outlet.name, language: outlet.language || 'en' }))
    : FEEDS.map(feed => ({ ...feed, language: feed.publication === 'BBC' ? 'en' : 'de' }));
  const batches = await Promise.all(jobs.map(feed => readOneFeed(feed, fetchImpl)));
  const seen = new Set();
  const all = [];
  for (const item of batches.flat()) {
    if (seen.has(item.permalink)) continue;
    seen.add(item.permalink);
    all.push(item);
  }
  return all;
}
