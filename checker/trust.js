// The one door every finding goes through before the writer sees it.
// Nothing here calls the network.
//
// The door sorts each finding into one of three (sourceCheck):
// - dropped: no http(s) link, a blocked site (sources/blocklist.json), a link
//   that does not lead to the outlet it names, a part of a listed site the
//   outlet does not write (a forum, reader blogs), or a page on a platform
//   such as YouTube that names no account anyone could be credited for;
// - listed: an outlet on the vetted list (sources/outlets.json and the older
//   lists), or an account on that list (an outlet's x_handles);
// - unlisted: anything else.
//
// Fix A1 dropped every unlisted finding. Rework R2 keeps them for the AI source
// judge (server/pipeline/judge.js): admitFindings() marks them "pending", and
// applyVerdicts() settles them. A "block" verdict drops the finding. An "ok"
// makes it "judged". Anything else, a timeout included, keeps it as
// "unverified", so the writer has to name the outlet and the disclosure marks it.
// keepTrusted() and untrustedReason() are still the strict A1 door: listed only.

// Aggregator links that only forward the listener to the outlet. Google News
// links point at news.google.com, so for those the outlet's own address
// (publisher_url, read from the item's <source url="...">) is what gets checked.
export const REDIRECT_HOSTS = ['news.google.com'];

// Sites where anyone can open an account. There the account is the source, not
// the site: x.com/nasa and x.com/someone are two different sources.
export const OPEN_PLATFORMS = ['x.com', 'youtube.com', 'youtu.be', 'facebook.com', 'instagram.com', 'tiktok.com', 'linkedin.com', 'threads.net', 'medium.com', 'bsky.app'];
const PLATFORM_ALIASES = { 'twitter.com': 'x.com' };
// The first part of a platform path that holds the account in its second part:
// youtube.com/channel/UC123, linkedin.com/company/nasa, bsky.app/profile/nasa.gov.
const ACCOUNT_FOLDERS = new Set(['channel', 'c', 'user', 'company', 'in', 'profile', 'groups', 'school', 'showcase', 'pages']);
// The first part of a platform path that is not an account: a video, a search, a share link.
const NOT_ACCOUNTS = new Set([
  'watch', 'shorts', 'live', 'embed', 'playlist', 'results', 'feed', 'p', 'reel', 'reels', 'tv', 'stories', 'explore',
  'i', 'search', 'hashtag', 'intent', 'share', 'sharer', 'sharer.php', 'home', 'notifications', 'messages', 'settings',
  'login', 'signup', 'm', 'pulse', 'posts', 'video', 'videos', 'photo', 'photos', 'events', 'permalink.php', 'story.php',
  'watch.php', 'tag', 'topic', 'topics', 'jobs', 'about', 'help', 'privacy', 'legal', 'status',
]);

// Two-letter country endings that put a site one level deeper: bbc.co.uk, abc.net.au.
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu', 'or', 'ne', 'go', 'gv', 'mil', 'nic', 'sch', 'nhs', 'ltd', 'plc']);

function cleanDomain(domain) {
  return String(domain || '').trim().toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
}

// A URL object for an http or https address. null for anything else:
// javascript:, data:, mailto:, an empty string, a bare word.
// The browser would also open "javascript://bbc.co.uk/%0Aalert(1)", and its
// host even looks like the BBC, so the scheme is checked before the host.
export function webAddress(url) {
  const text = String(url || '').trim();
  if (!/^https?:\/\//i.test(text)) return null;
  let parsed;
  try { parsed = new URL(text); } catch { return null; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return parsed.hostname ? parsed : null;
}

export function hostOf(url) {
  const parsed = webAddress(url);
  return parsed ? cleanDomain(parsed.hostname) : '';
}

// True when the address's host is a listed domain or a subdomain of one.
// news.bbc.co.uk passes for bbc.co.uk. evilbbc.co.uk does not.
export function domainAllowed(url, domains) {
  let host;
  try { host = cleanDomain(new URL(url).hostname); }
  catch { return false; }
  if (!host) return false;
  return [...(domains || [])].map(cleanDomain).some(domain => domain && (host === domain || host.endsWith('.' + domain)));
}

// One list from several vetted lists: lower case, no "www.", no duplicates.
// An entry that is not a plain domain name is ignored rather than trusted.
export function mergeDomains(...lists) {
  const all = new Set();
  for (const list of lists) {
    for (const domain of list || []) {
      const clean = cleanDomain(domain);
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(clean)) all.add(clean);
    }
  }
  return [...all].sort();
}

// The site a host belongs to, near enough: news.bbc.co.uk and www.bbc.co.uk are
// both bbc.co.uk, edition.cnn.com is cnn.com.
export function siteOf(host) {
  const labels = cleanDomain(host).split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const take = labels.at(-1).length === 2 && SECOND_LEVEL.has(labels.at(-2)) ? 3 : 2;
  return labels.slice(-take).join('.');
}

// A path in lower case, with %41-style escapes of plain characters undone and
// doubled slashes made single, so "/F%6Frum//x" is compared as "/forum/x".
function plainPath(pathname) {
  return String(pathname || '/')
    .replace(/%[0-9a-f]{2}/gi, sequence => {
      const code = parseInt(sequence.slice(1), 16);
      return code < 0x80 ? String.fromCharCode(code) : sequence;
    })
    .replace(/\/{2,}/g, '/')
    .toLowerCase();
}

// A listed site can hold pages its own newsroom did not write: a forum, reader
// blogs, paid press releases. sources/outlets.json lists those parts in each
// outlet's "exclude". An entry is a host, which covers everything under it
// (forums.macrumors.com), or a host and a path ending in / (heise.de/forum/).
// Returns the entry that covers the address, or '' when none does.
export function exclusionFor(url, entries) {
  const parsed = webAddress(url);
  if (!parsed) return '';
  const host = cleanDomain(parsed.hostname);
  const pathname = plainPath(parsed.pathname);
  const withSlash = pathname.endsWith('/') ? pathname : `${pathname}/`;
  for (const entry of entries || []) {
    const text = String(entry || '').trim().toLowerCase();
    const slash = text.indexOf('/');
    const entryHost = cleanDomain(slash === -1 ? text : text.slice(0, slash));
    if (!entryHost || (host !== entryHost && !host.endsWith('.' + entryHost))) continue;
    if (slash === -1) return text;
    const entryPath = text.slice(slash);
    if (withSlash.startsWith(entryPath.endsWith('/') ? entryPath : `${entryPath}/`)) return text;
  }
  return '';
}

// The blocked domain that covers the address, or ''. Like a listed domain, a
// blocked one covers its subdomains.
export function blockedBy(url, blocked) {
  const host = hostOf(url);
  if (!host) return '';
  for (const entry of blocked || []) {
    const domain = cleanDomain(entry);
    if (domain && (host === domain || host.endsWith('.' + domain))) return domain;
  }
  return '';
}

// The open platform a host belongs to, or ''. m.youtube.com and twitter.com count.
export function platformOf(host) {
  const bare = cleanDomain(host).replace(/^(m|mobile)\./, '');
  const name = PLATFORM_ALIASES[bare] || bare;
  return OPEN_PLATFORMS.includes(name) ? name : '';
}

function accountOf(platform, pathname) {
  if (platform === 'youtu.be') return '';
  const parts = plainPath(pathname).split('/').filter(Boolean);
  if (!parts.length || NOT_ACCOUNTS.has(parts[0])) return '';
  const account = ACCOUNT_FOLDERS.has(parts[0])
    ? (parts[1] ? `${parts[0]}/${parts[1].replace(/^@/, '')}` : '')
    : parts[0].replace(/^@/, '');
  return /^[a-z0-9._-]+(\/[a-z0-9._-]+)?$/.test(account) && account.length <= 80 ? account : '';
}

// What a verdict is about: the host for a website (teslarati.com), and the
// platform plus the account for a post (x.com/spacex, youtube.com/nasa).
// A platform page that names no account gives just the platform.
export function sourceKey(url) {
  const parsed = webAddress(url);
  if (!parsed) return '';
  const host = cleanDomain(parsed.hostname);
  const platform = platformOf(host);
  if (!platform) return host;
  const account = accountOf(platform, parsed.pathname);
  return account ? `${platform}/${account}` : platform;
}

function dropped(reason, source = '') {
  return { status: 'dropped', reason, source };
}

// Sorts one finding: { status: 'listed' | 'unlisted' | 'dropped', reason, source }.
// lists.listed: vetted domains. lists.excluded: parts of listed sites that do not
// count. lists.blocked: blocked domains. lists.handles: listed accounts, as
// source keys such as "x.com/spacex".
export function sourceCheck(claim, { listed = [], excluded = [], blocked = [], handles = [] } = {}) {
  const link = webAddress(claim && claim.source_url);
  if (!link) return dropped('its link is not an http(s) address');
  const outlet = claim.publisher_url ? webAddress(claim.publisher_url) : link;
  if (!outlet) return dropped('its outlet address is not an http(s) address');
  const outletHost = cleanDomain(outlet.hostname);
  const linkHost = cleanDomain(link.hostname);
  const source = sourceKey(outlet.href);
  // A forwarding link with no outlet named behind it says nothing about who wrote it.
  if (REDIRECT_HOSTS.includes(outletHost)) return dropped(`${outletHost} only forwards to an outlet it does not name`, source);
  const block = blockedBy(outlet.href, blocked) || blockedBy(link.href, blocked);
  if (block) return dropped(`${block} is on the blocklist`, source);
  // When the outlet is named separately, the spoken link must still lead there:
  // to the outlet's own site, a listed site, or a known redirect such as Google News.
  if (claim.publisher_url && siteOf(linkHost) !== siteOf(outletHost) && !domainAllowed(link.href, listed) && !REDIRECT_HOSTS.includes(linkHost)) {
    return dropped(`its link goes to ${linkHost}, not to the outlet`, source);
  }
  // A part of a listed site that the outlet does not write.
  const part = exclusionFor(outlet.href, excluded) || exclusionFor(link.href, excluded);
  if (part) return dropped(`${part} is a forum, reader blog or press-release part of a listed site, not the outlet's own reporting`, source);
  const platform = platformOf(outletHost);
  if (platform) {
    if (!source.includes('/')) return dropped(`a page on ${platform} that names no account, so nobody can be credited`, source);
    if ((handles || []).map(handle => String(handle).toLowerCase()).includes(source)) return { status: 'listed', reason: '', source };
    return { status: 'unlisted', reason: `${source} is not on the trusted list`, source };
  }
  if (domainAllowed(outlet.href, listed)) return { status: 'listed', reason: '', source };
  return { status: 'unlisted', reason: `${outletHost} is not on the trusted list`, source };
}

// The strict door of fix A1: why a finding may not pass, or '' when it may.
// Only listed outlets pass. excluded lists the parts of listed sites the outlets
// do not write (see exclusionFor); it can only turn a finding away.
export function untrustedReason(claim, allowedDomains, excluded = []) {
  const check = sourceCheck(claim, { listed: allowedDomains, excluded });
  return check.status === 'listed' ? '' : check.reason;
}

// The strict door: only the findings whose outlet is listed. onDrop(claim, reason)
// is called for every finding that is turned away, so the caller can log it.
export function keepTrusted(claims, allowedDomains, { onDrop, excluded } = {}) {
  const kept = [];
  for (const claim of claims || []) {
    const reason = untrustedReason(claim, allowedDomains, excluded);
    if (reason) {
      if (onDrop) onDrop(claim, reason);
      continue;
    }
    kept.push(claim);
  }
  return kept;
}

const SETTLED = new Set(['judged', 'unverified']);

// The wide door of rework R2. It drops what is clearly unusable and marks the
// rest: outlet_check "listed", or "pending" until the judge has spoken. A
// finding that was already judged keeps its mark when it passes again.
// unlisted: 'drop' turns it back into the strict door (UNLISTED_SOURCES=drop).
export function admitFindings(claims, lists = {}, { onDrop, unlisted = 'judge' } = {}) {
  const kept = [];
  for (const claim of claims || []) {
    const check = sourceCheck(claim, lists);
    const refused = check.status === 'dropped' || (check.status === 'unlisted' && unlisted === 'drop');
    if (refused) {
      if (onDrop) onDrop(claim, check.reason);
      continue;
    }
    const outlet = check.status === 'listed' ? 'listed' : (SETTLED.has(claim.outlet_check) ? claim.outlet_check : 'pending');
    kept.push({ ...claim, source_key: check.source, outlet_check: outlet, unverified_outlet: outlet === 'unverified' });
  }
  return kept;
}

// After the judge: verdicts maps a source key to { verdict, reason }. "block"
// drops the finding, "ok" makes it "judged". No verdict, or "unsure", keeps it
// as "unverified". With no verdicts at all, every pending finding is unverified.
export function applyVerdicts(claims, verdicts, { onDrop } = {}) {
  const lookup = key => (verdicts instanceof Map ? verdicts.get(key) : verdicts && verdicts[key]);
  const kept = [];
  for (const claim of claims || []) {
    if (claim.outlet_check !== 'pending') {
      kept.push(claim);
      continue;
    }
    const verdict = lookup(claim.source_key);
    if (verdict && verdict.verdict === 'block') {
      if (onDrop) onDrop(claim, `the source judge blocked ${claim.source_key}${verdict.reason ? `: ${verdict.reason}` : ''}`);
      continue;
    }
    const outlet = verdict && verdict.verdict === 'ok' ? 'judged' : 'unverified';
    kept.push({ ...claim, outlet_check: outlet, unverified_outlet: outlet === 'unverified' });
  }
  return kept;
}
