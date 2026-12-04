// Read feeds from the trusted registry. Full article pages are fetched only
// when fetchIfAllowed says the domain is on the list for this question.

import { domainAllowed, hostOf, sourceCheck } from '../../checker/trust.js';

const networkFetch = globalThis.fetch;
const FEED_TTL_MS = 3 * 60 * 1000;
const FEED_CACHE = new Map();
export const FETCH_TIMEOUT_MS = 3500;
// Google News gets a real deadline: the request is cancelled, not just ignored.
export const SEARCH_TIMEOUT_MS = 8000;

export function clearFeedCache() {
  FEED_CACHE.clear();
}

export const FEEDS = [
  { url: 'https://www.ndr.de/nachrichten/hamburg/index-rss.xml', publication: 'NDR Hamburg' },
  { url: 'https://www.tagesschau.de/xml/rss2/', publication: 'tagesschau' },
  { url: 'https://feeds.bbci.co.uk/news/rss.xml', publication: 'BBC' },
];

const SKIP = new Set('the and for with from that this what news there about today heute eine einer einem der die das und ist sind sind was gibt gibt es over into your you'.split(' '));

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '',
  ndash: '–', mdash: '—', hellip: '…', middot: '·', euro: '€', pound: '£',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', euml: 'ë', iuml: 'ï',
};

// One level of entities, in one pass, so "&amp;lt;" becomes "&lt;" and not "<".
// The article reader (article.js) uses it too.
export function unescapeEntities(text) {
  return String(text || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, name) => {
    if (name[0] === '#') {
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : whole;
  });
}

// Only things that look like tags: "<a href=...>", "</font>", "<br/>". A "<" in
// running text ("growth < 2%") is left alone, so its number is not cut away.
function stripTags(text) {
  return text.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<\/?[a-z][^<>]*>/gi, ' ');
}

// Un-escape first, then strip tags. Google News sends its description as escaped
// HTML (&lt;a href=...&gt;). Stripping tags first left that HTML, and the digits
// of its colour code (#6f6f6f), in the text. The escaped HTML carries its own
// entities (&amp;nbsp;), so the same two steps run once more.
function decode(raw) {
  const inner = String(raw || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return stripTags(unescapeEntities(stripTags(unescapeEntities(inner))))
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

// Google News names the outlet in <source url="https://www.bbc.com">BBC</source>.
function sourceOf(block) {
  const match = block.match(/<source\b([^>]*)>([\s\S]*?)<\/source>/i);
  const url = match && match[1].match(/\burl\s*=\s*["']([^"']*)["']/i);
  if (!url) return { name: '', url: '' };
  return { name: decode(match[2]), url: decode(url[1]) };
}

// RSS says <pubDate>, Atom <published> or <updated>, RDF feeds (heise) <dc:date>.
function dateOf(block) {
  for (const name of ['pubDate', 'published', 'updated', 'dc:date']) {
    const time = Date.parse(field(block, name));
    if (Number.isFinite(time)) return new Date(time).toISOString();
  }
  return null;
}

// RSS uses <item>. Atom (The Verge, for example) uses <entry> and a link href.
// headlines: true is for a search feed such as Google News. There only the
// item's own headline is used. Its description lists other outlets' headlines,
// and those outlets were never checked.
export function parseFeed(xml, publication, { headlines = false } = {}) {
  const items = [];
  const re = /<item\b[\s\S]*?<\/item>|<entry\b[\s\S]*?<\/entry>/gi;
  let match;
  while ((match = re.exec(xml))) {
    const block = match[0];
    const source = sourceOf(block);
    let title = field(block, 'title');
    // Google News ends each headline with " - Outlet". The outlet is named in
    // <source>, so cut exactly that. Cutting at the last " - " broke headlines that contain one.
    if (source.name && title.endsWith(` - ${source.name}`)) title = title.slice(0, -(source.name.length + 3)).trim();
    let link = field(block, 'link');
    if (!/^https?:/i.test(link)) link = entryLink(block) || link;
    if (!title || !link) continue;
    const shared = {
      title,
      permalink: link,
      publisher_url: source.url || null,
      published: dateOf(block),
      language: publication === 'BBC' ? 'en' : 'de',
    };
    if (headlines) {
      items.push({ ...shared, publication: source.name || hostOf(link) || publication, text_content: title, headline_only: true });
      continue;
    }
    const summary = field(block, 'content:encoded') || field(block, 'description') || field(block, 'summary') || field(block, 'content');
    if (summary.length < 40) continue;
    items.push({ ...shared, publication, text_content: `${title}. ${summary}`.slice(0, 12000) });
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

// Google News for any subject. Each item is checked by its outlet's own address
// (<source url>), not by the Google redirect. Items from outlets on the vetted
// list (allowedDomains) come first. An item from an outlet that is not on it is
// kept for the AI source judge (rework R2), unless unlisted is 'drop'. Always
// dropped: an item that names no outlet, a blocked outlet, and a part of a listed
// site that the outlet does not write (excluded: a forum, reader blogs).
// The request is cancelled after timeoutMs.
export async function loadSearch(query, language, { allowedDomains = [], excluded = [], blocked = [], unlisted = 'judge', limit = 5, timeoutMs = SEARCH_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  try {
    const response = await fetchImpl(searchUrl(query, language), {
      headers: { 'User-Agent': 'LiquidBriefing/0.1' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return [];
    const lang = ['en', 'de', 'nl'].includes(language) ? language : 'en';
    const items = parseFeed(await response.text(), 'Google News', { headlines: true }).map(item => ({ ...item, language: lang }));
    const lists = { listed: allowedDomains, excluded, blocked };
    const status = item => sourceCheck({ source_url: item.permalink, publisher_url: item.publisher_url }, lists).status;
    const listed = items.filter(item => status(item) === 'listed');
    const others = unlisted === 'drop' ? [] : items.filter(item => status(item) === 'unlisted');
    console.log(`[briefing] news search kept ${listed.length + others.length} of ${items.length} items, ${listed.length} from listed outlets`);
    return [...listed, ...others].slice(0, limit);
  } catch {
    return [];
  }
}

// The outlet's own address. A story in its feed must link to its site (or to
// another listed one), so a tracker link in a feed is not taken for the outlet.
function outletHome(outlet) {
  if (!outlet) return null;
  if (outlet.homepage) return outlet.homepage;
  const domain = Array.isArray(outlet.domains) ? outlet.domains[0] : '';
  return domain ? `https://${domain}` : null;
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
    const items = parseFeed(await response.text(), feed.publication).map(item => ({ ...item, language: feed.language, publisher_url: item.publisher_url || feed.home || null }));
    if (useCache) FEED_CACHE.set(feed.url, { at: Date.now(), items });
    return items;
  } catch {
    return [];
  }
}

export async function loadFeeds(fetchImpl = fetch, feedUrls = null, outlet = null) {
  const jobs = feedUrls
    ? feedUrls.map(url => ({ url, publication: outlet.name, language: outlet.language || 'en', home: outletHome(outlet) }))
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
