// The one door every finding goes through before the writer sees it.
// People decide which outlets are trusted (the files in sources/). This file
// makes sure nothing else gets in: a finding is kept only when its address is
// an http(s) address on a vetted domain. Nothing here calls the network.

// Aggregator links that only forward the listener to the outlet. Google News
// links point at news.google.com, so for those the outlet's own address
// (publisher_url, read from the item's <source url="...">) is what gets checked.
export const REDIRECT_HOSTS = ['news.google.com'];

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

// Why a finding may not pass the door, or '' when it may. excluded lists the
// parts of listed sites the outlets do not write (see exclusionFor). It can
// only turn a finding away, never let one in.
export function untrustedReason(claim, allowedDomains, excluded = []) {
  const link = webAddress(claim && claim.source_url);
  if (!link) return 'its link is not an http(s) address';
  const outlet = claim.publisher_url ? webAddress(claim.publisher_url) : link;
  if (!outlet) return 'its outlet address is not an http(s) address';
  if (!domainAllowed(outlet.href, allowedDomains)) return `${cleanDomain(outlet.hostname)} is not on the trusted list`;
  // When the outlet is named separately, the spoken link must still lead there:
  // to a trusted site, or through a known redirect such as Google News.
  if (claim.publisher_url && !domainAllowed(link.href, allowedDomains) && !REDIRECT_HOSTS.includes(cleanDomain(link.hostname))) {
    return `its link goes to ${cleanDomain(link.hostname)}, not to the outlet`;
  }
  // Listed, but in a part of the site the outlet does not write.
  const part = exclusionFor(outlet.href, excluded) || exclusionFor(link.href, excluded);
  if (part) return `${part} is a forum, reader blog or press-release part of a listed site, not the outlet's own reporting`;
  return '';
}

// The door. Returns only the findings whose address passes. onDrop(claim, reason)
// is called for every finding that is turned away, so the caller can log it.
// excluded: the parts of listed sites that do not count (see exclusionFor).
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
