// Reading the article behind a finding (rework R3). A feed gives a short blurb
// and Google News only a headline, so the writer had little to work with. Now
// the pages of the top findings are fetched in parallel: each page has its own
// budget, all of them share one overall budget, and the request itself is
// cancelled when time is up. A small extractor of our own (no extra library)
// pulls out the main text: the article body the page declares for search
// engines (JSON-LD), else the paragraphs of its <article> or <main>. The writer
// gets the key paragraphs, at most ARTICLE_CHARS characters per finding, and the
// gate counts them as part of that finding. When anything goes wrong, the
// finding keeps its blurb, as before.
//
// Google News links are redirects. Where it is cheap, they are resolved to the
// real article address: an old-style link carries the address inside it, and
// otherwise Google's answer is read once, without following it further.
//
// The server now fetches addresses that come from the web, so every address,
// and every redirect, is checked before the request (safeFetchAddress): http(s)
// on the normal port, a public host name, never an IP address, and, for real
// requests, a host whose addresses are all public.

import dns from 'node:dns';
import net from 'node:net';
import { siteOf, webAddress } from '../../checker/trust.js';
import { newestFirst } from './briefing.js';
import { unescapeEntities } from './rss.js';

export const PAGE_BUDGET_MS = 2500;
export const ARTICLES_BUDGET_MS = 4000;
export const ARTICLE_CHARS = 1200;
export const MAX_ARTICLES = 10;
// A finding shorter than this is worth reading in full. Feed blurbs are at most 500.
const SHORT_FINDING = 600;
// Less than this from a page is no better than the blurb.
const MIN_ARTICLE_CHARS = 80;
const MAX_PAGE_BYTES = 1_500_000;
const MAX_REDIRECTS = 4;
const GOOGLE_NEWS = 'news.google.com';
const USER_AGENT = 'Mozilla/5.0 (compatible; LiquidBriefing/0.1)';
const networkFetch = globalThis.fetch;

// ---------- Which addresses may be fetched ----------

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.corp', '.home.arpa'];

function privateIPv4(address) {
  const [a, b] = address.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && (b === 168 || b === 0))
    || (a === 198 && (b === 18 || b === 19));
}

// True for an address that is not on the public internet: private, loopback,
// link-local (169.254.169.254 is the cloud metadata service), and the like.
export function privateAddress(address) {
  const text = String(address || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIPv4(text)) return privateIPv4(text);
  if (!net.isIPv6(text)) return true;
  if (text === '::' || text === '::1') return true;
  const mapped = text.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateIPv4(mapped[1]);
  return /^(fc|fd|fe[89ab]|ff|64:ff9b|2001:db8|::ffff)/.test(text);
}

// The address as a URL when the server may fetch it, else null.
export function safeFetchAddress(url) {
  const address = webAddress(url);
  if (!address || address.username || address.password || address.port) return null;
  const host = address.hostname.toLowerCase().replace(/\.$/, '');
  // A news page has a host name. An IP address (127.0.0.1, [::1], 10.0.0.5) is refused outright.
  if (net.isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.')) return null;
  if (host === 'localhost' || LOCAL_SUFFIXES.some(suffix => host.endsWith(suffix))) return null;
  return address;
}

// Before a real request, the host's addresses are looked up, so a public name
// that points at a private address is refused. A test's fake fetch connects
// nowhere, so nothing is looked up then.
async function resolvesPublic(host, lookup) {
  try {
    const records = await lookup(host, { all: true });
    return records.length > 0 && records.every(record => !privateAddress(record.address));
  } catch {
    return false;
  }
}

// The promise's value, or fallback as soon as the signal aborts, even when the
// promise itself never settles.
function withSignal(promise, signal, fallback) {
  if (!signal) return promise.catch(() => fallback);
  if (signal.aborted) return Promise.resolve(fallback);
  return new Promise(resolve => {
    const onAbort = () => resolve(fallback);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      () => { signal.removeEventListener('abort', onAbort); resolve(fallback); },
    );
  });
}

function header(response, name) {
  return (response && response.headers && typeof response.headers.get === 'function' && response.headers.get(name)) || '';
}

function siteOfUrl(url) {
  const address = webAddress(url);
  return address ? siteOf(address.hostname) : '';
}

// ---------- Fetching a page ----------

// The page's text, decoded in its own character set, cut at MAX_PAGE_BYTES.
function decodeBytes(bytes, type) {
  const head = bytes.subarray(0, 4096).toString('latin1');
  const label = (String(type || '').match(/charset=["']?([\w-]+)/i) || head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
  try {
    return new TextDecoder(label.toLowerCase()).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

async function readCapped(response) {
  const type = header(response, 'content-type');
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (size < MAX_PAGE_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      size += value.byteLength;
    }
    reader.cancel().catch(() => {});
    return decodeBytes(Buffer.concat(chunks).subarray(0, MAX_PAGE_BYTES), type);
  }
  const text = typeof response.text === 'function' ? await response.text() : '';
  return String(text || '').slice(0, MAX_PAGE_BYTES);
}

// One page. Redirects are followed by hand, at most MAX_REDIRECTS, so each one
// is checked like the first address. Returns { url, html } or null.
async function fetchPage(url, { signal, fetchImpl, lookup }) {
  let address = safeFetchAddress(url);
  for (let hop = 0; address && hop <= MAX_REDIRECTS; hop += 1) {
    if (lookup && !(await withSignal(resolvesPublic(address.hostname, lookup), signal, false))) return null;
    const response = await fetchImpl(address.href, {
      redirect: 'manual',
      signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
    });
    const status = response.status || (response.ok ? 200 : 0);
    if (status >= 300 && status < 400) {
      const location = header(response, 'location');
      if (!location) return null;
      try { address = safeFetchAddress(new URL(location, address.href).href); } catch { return null; }
      continue;
    }
    if (!response.ok) return null;
    const type = header(response, 'content-type');
    if (type && !/html|xml|text\/plain/i.test(type)) return null;
    return { url: address.href, html: await readCapped(response) };
  }
  return null;
}

// ---------- Google News ----------

export function isGoogleNews(url) {
  const address = webAddress(url);
  return Boolean(address) && address.hostname.toLowerCase() === GOOGLE_NEWS;
}

// An old-style Google News link (…/rss/articles/CBMi…) carries the article's
// address inside it, base64-encoded, as a length-prefixed field. Newer links
// carry only a token, and then this returns ''.
export function googleNewsTarget(url) {
  const address = webAddress(url);
  if (!address || address.hostname.toLowerCase() !== GOOGLE_NEWS) return '';
  const id = (address.pathname.match(/\/articles\/([A-Za-z0-9_-]+)/) || [])[1];
  if (!id) return '';
  const bytes = Buffer.from(id, 'base64url');
  const start = bytes.indexOf('http');
  if (start < 0) return '';
  // The one or two bytes before the address give its length.
  for (const width of [1, 2]) {
    const at = start - width;
    if (at < 0) continue;
    let length = 0;
    let fits = true;
    for (let i = at; i < start; i += 1) {
      const more = Boolean(bytes[i] & 0x80);
      if (more === (i === start - 1)) { fits = false; break; }
      length |= (bytes[i] & 0x7f) << (7 * (i - at));
    }
    if (!fits || start + length > bytes.length) continue;
    const target = bytes.subarray(start, start + length).toString('latin1');
    if (/^https?:\/\/[\x21-\x7e]+$/.test(target) && webAddress(target)) return target;
  }
  return '';
}

// Addresses a Google News page points to: the article address it carries in
// data-n-au, a meta refresh, and its links.
function pageTargets(html) {
  const found = [];
  for (const match of html.matchAll(/data-n-au="([^"]+)"/g)) found.push(match[1]);
  const refresh = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'>\s]+)/i);
  if (refresh) found.push(refresh[1]);
  for (const match of html.matchAll(/<a\b[^>]*\bhref="(https?:\/\/[^"]+)"/gi)) found.push(match[1]);
  return found.map(target => unescapeEntities(target));
}

// The real address behind a Google News link, or '' when it cannot be found
// quickly. publisher is the outlet's own address from the feed: the target
// must be on that outlet's site, so a link cannot pass off another site's page
// as the outlet's.
export async function resolveGoogleNews(url, { publisher, signal, fetchImpl = globalThis.fetch } = {}) {
  const site = siteOfUrl(publisher);
  if (!site) return '';
  const fits = target => {
    const address = safeFetchAddress(target);
    return Boolean(address) && address.hostname.toLowerCase() !== GOOGLE_NEWS && siteOf(address.hostname) === site;
  };
  const offline = googleNewsTarget(url);
  if (offline) return fits(offline) ? offline : '';
  const address = safeFetchAddress(url);
  if (!address) return '';
  try {
    // One request. A redirect off Google is the answer; it is not followed here.
    const response = await fetchImpl(address.href, { redirect: 'manual', signal, headers: { 'User-Agent': USER_AGENT } });
    const location = header(response, 'location');
    if (location) {
      const target = new URL(location, address.href).href;
      return fits(target) ? target : '';
    }
    if (!response.ok) return '';
    return pageTargets(await readCapped(response)).find(fits) || '';
  } catch {
    return '';
  }
}

// ---------- Finding the article text in a page ----------

function htmlText(html) {
  return unescapeEntities(String(html || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// Lines a page repeats around every story. Only short paragraphs are checked,
// so a story about cookies or newsletters keeps its own paragraphs.
const BOILERPLATE = /(accept (all )?cookies|cookie (settings|policy)|sign up (for|to)|subscribe (to|now)|newsletter|all rights reserved|advertisement|enable javascript|your browser|read more|related:|lesen sie auch|mehr zum thema|jetzt abonnieren|lees ook|meer over dit onderwerp|schrijf je in)/i;
const isBoilerplate = text => text.length < 220 && BOILERPLATE.test(text);

// Parts of a page that are never the story.
const NOT_STORY = /<(script|style|noscript|template|svg|nav|header|footer|aside|form|figure|figcaption|button|select|iframe)\b[\s\S]*?<\/\1\s*>/gi;

// Sentences, split only where a sentence really ends: "0.4%" stays whole.
function sentencesOf(text) {
  return text.split(/(?<=[.!?]["'”’)]?)\s+(?=["“„‚'(]?[\p{Lu}\d])/u).filter(Boolean);
}

function usable(paragraphs) {
  const seen = new Set();
  return paragraphs.filter(text => {
    if (text.length < 40 || isBoilerplate(text) || seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}

// An article body is often one long block. Then every three sentences make a paragraph.
function bodyParagraphs(raw) {
  let parts = String(raw).split(/\r?\n+/).map(htmlText).filter(Boolean);
  if (parts.length === 1 && parts[0].length > 600) {
    const sentences = sentencesOf(parts[0]);
    parts = [];
    for (let i = 0; i < sentences.length; i += 3) parts.push(sentences.slice(i, i + 3).join(' '));
  }
  return usable(parts);
}

function articleBodyIn(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return '';
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = articleBodyIn(item, depth + 1);
      if (found) return found;
    }
    return '';
  }
  if (typeof node.articleBody === 'string') return node.articleBody;
  for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage']) {
    const found = articleBodyIn(node[key], depth + 1);
    if (found) return found;
  }
  return '';
}

function paragraphsIn(html) {
  return [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)].map(match => htmlText(match[1]));
}

// The <article> or <main> block with the most paragraph text.
function largestBlock(html, tag) {
  let best = '';
  let bestSize = 0;
  for (const match of html.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'gi'))) {
    const size = paragraphsIn(match[1]).reduce((sum, text) => sum + text.length, 0);
    if (size > bestSize) { best = match[1]; bestSize = size; }
  }
  return bestSize >= 200 ? best : '';
}

function metaContent(html, name) {
  const tag = (html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*>`, 'i')) || [])[0];
  const content = tag && (tag.match(/content=["']([^"']*)["']/i) || [])[1];
  return content ? htmlText(content) : '';
}

// The story's paragraphs, in page order. [] when the page has none.
export function extractArticle(html) {
  const page = String(html || '');
  for (const match of page.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    let data;
    try { data = JSON.parse(match[1].trim()); } catch { continue; }
    const body = articleBodyIn(data);
    if (body.length >= 200) {
      const paragraphs = bodyParagraphs(body);
      if (paragraphs.length) return paragraphs;
    }
  }
  const visible = page.replace(/<!--[\s\S]*?-->/g, ' ').replace(NOT_STORY, ' ');
  const scope = largestBlock(visible, 'article') || largestBlock(visible, 'main') || visible;
  const paragraphs = usable(paragraphsIn(scope));
  if (paragraphs.length) return paragraphs;
  const description = metaContent(page, 'og:description') || metaContent(page, 'description');
  return description.length >= 40 ? [description] : [];
}

// ---------- The key paragraphs ----------

const KEY_STOP = new Set('that this with from have were their there which about after before would could also more than into over said says will been they them what when where your just only most some other news happened happening'.split(' '));

function keyWords(text) {
  return new Set(String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 4 && !KEY_STOP.has(word)));
}

// Text cut to at most room characters, at the end of a sentence when it can be.
function fitTo(text, room) {
  if (text.length <= room) return text;
  let kept = '';
  for (const sentence of sentencesOf(text)) {
    const next = kept ? `${kept} ${sentence}` : sentence;
    if (next.length > room) break;
    kept = next;
  }
  if (kept) return kept;
  const cut = text.slice(0, Math.max(0, room - 1));
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : cut.length)}…`;
}

// The lead paragraph, then the paragraphs that share the most words with the
// question and the headline, then the rest in page order, as long as they fit
// in cap characters. Returned in page order.
export function keyParagraphs(paragraphs, { question = '', headline = '', cap = ARTICLE_CHARS } = {}) {
  const list = (paragraphs || []).filter(Boolean);
  if (!list.length) return '';
  const wanted = keyWords(`${question} ${headline}`);
  const ranked = list
    .map((text, index) => ({ text, index, score: index === 0 ? Infinity : [...keyWords(text)].filter(word => wanted.has(word)).length }))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen = [];
  let used = 0;
  for (const row of ranked) {
    const room = cap - used - (chosen.length ? 2 : 0);
    const text = chosen.length ? row.text : fitTo(row.text, room);
    if (!text || text.length > room) continue;
    chosen.push({ index: row.index, text });
    used += text.length + (chosen.length > 1 ? 2 : 0);
  }
  return chosen.sort((a, b) => a.index - b.index).map(row => row.text).join('\n\n');
}

// ---------- Reading the top findings ----------

function worthReading(claim) {
  return Boolean(claim) && claim.source_kind !== 'social' && webAddress(claim.source_url)
    && (claim.headline_only || String(claim.statement || '').length < SHORT_FINDING);
}

async function readOne(claim, { question, fetchImpl, lookup, signal }) {
  let url = claim.source_url;
  let resolved = '';
  if (isGoogleNews(url)) {
    resolved = await resolveGoogleNews(url, { publisher: claim.publisher_url, signal, fetchImpl });
    // Google's own page is not the article, so without a target there is nothing to read.
    if (!resolved) return { resolved: '', text: '' };
    url = resolved;
  }
  const page = await fetchPage(url, { signal, fetchImpl, lookup });
  if (!page) return { resolved, text: '' };
  // A redirect may lead within the site, or to the outlet's own site, not elsewhere.
  const sites = new Set([siteOfUrl(url), siteOfUrl(claim.publisher_url)].filter(Boolean));
  if (!sites.has(siteOfUrl(page.url))) return { resolved, text: '' };
  // A feed is not an article page.
  if (/<(rss|feed|rdf:RDF)\b/i.test(page.html.slice(0, 2000))) return { resolved, text: '' };
  const text = keyParagraphs(extractArticle(page.html), { question, headline: claim.statement });
  return { resolved, url: page.url, text: text.length >= MIN_ARTICLE_CHARS ? text : '' };
}

// Reads the pages of the top findings, in parallel. claims: the findings, best
// first. Returns { claims, stats }: the same findings, and the ones that were
// read now carry article_text (the key paragraphs) and article_url. A Google
// News link that could be resolved is replaced by the article's own address,
// so the door can check it again. A finding that could not be read is
// returned as it was. Never throws.
export async function readArticles(claims, {
  question = '',
  fetchImpl = globalThis.fetch,
  lookup,
  signal,
  budgetMs = ARTICLES_BUDGET_MS,
  pageMs = PAGE_BUDGET_MS,
  max = MAX_ARTICLES,
} = {}) {
  const started = Date.now();
  const list = Array.isArray(claims) ? claims : [];
  const stats = { asked: 0, read: 0, resolved: 0, failed: 0, ms: 0 };
  // One read per page, shared by the findings that come from it. Newest first,
  // as the writer gets them.
  const pages = new Map();
  for (const claim of newestFirst(list.filter(worthReading))) {
    if (pages.size >= max) break;
    if (!pages.has(claim.source_url)) pages.set(claim.source_url, claim);
  }
  stats.asked = pages.size;
  if (!pages.size) return { claims: list, stats };
  const overall = AbortSignal.timeout(budgetMs);
  const all = signal ? AbortSignal.any([signal, overall]) : overall;
  const dnsLookup = lookup !== undefined ? lookup : (fetchImpl === networkFetch ? dns.promises.lookup : null);
  const results = new Map(await Promise.all([...pages].map(async ([url, claim]) => {
    const page = AbortSignal.any([all, AbortSignal.timeout(pageMs)]);
    const result = await withSignal(readOne(claim, { question, fetchImpl, lookup: dnsLookup, signal: page }), page, null);
    return [url, result || { resolved: '', text: '' }];
  })));
  for (const result of results.values()) {
    if (result.resolved) stats.resolved += 1;
    if (result.text) stats.read += 1;
  }
  stats.failed = stats.asked - stats.read;
  stats.ms = Date.now() - started;
  const updated = list.map(claim => {
    const result = results.get(claim.source_url);
    if (!result || (!result.resolved && !result.text)) return claim;
    const next = { ...claim };
    if (result.resolved) {
      next.google_news_url = claim.source_url;
      next.source_url = result.resolved;
    }
    if (result.text) {
      next.article_text = result.text;
      next.article_url = result.url;
      // The writer may now say what the article says, not only the headline.
      next.headline_only = false;
    }
    return next;
  });
  return { claims: updated, stats };
}
