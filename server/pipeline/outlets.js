// The vetted outlet list, sources/outlets.json: several hundred news outlets,
// wires, trade papers, official bodies, journals and company newsrooms, each
// with its domains, country, languages, beats and type.
//
// A finding from one of these domains passes the trusted-domain door
// (checker/trust.js) without being judged again, unless its page is in a part
// of the site the outlet does not write (the outlet's "exclude"). Claude Code
// wrote the first version of the list from its own knowledge, so people still
// have to review it (the file's "made_by" note says so). Nothing here calls
// the network.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeDomains, webAddress } from '../../checker/trust.js';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../sources/outlets.json');
const BLOCKLIST_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../sources/blocklist.json');

// The kinds of source. sources/outlets.json says what each one means.
export const OUTLET_TYPES = ['news', 'wire', 'trade', 'official', 'science', 'company'];

// Every field an outlet may have. Anything else is a typo, such as "domain" for "domains".
const FIELDS = new Set(['id', 'name', 'domains', 'exclude', 'country', 'languages', 'region', 'beats', 'type', 'feeds', 'x_handles']);

// A plain domain in lower case, without "www.": bbc.co.uk, news.mit.edu, blog.google.
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
// A part of the outlet's site that it does not write (a forum, reader blogs, paid
// press releases): a host, forums.macrumors.com, or a host and a path ending in /,
// heise.de/forum/. Lower case, without "www.".
const EXCLUDE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/([a-z0-9._~-]+\/)+)?$/;
// ISO country code, or INT for an outlet that belongs to no one country.
const COUNTRY = /^([A-Z]{2}|INT)$/;
// Two-letter language code: en, de, nl.
const LANGUAGE = /^[a-z]{2}$/;
// An X handle without the @: letters, digits and _, at most 15 characters.
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;

let cached = null;

// The whole file: the note, the types, the beats and the outlets. Read once.
export function loadOutletFile() {
  if (!cached) cached = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  return cached;
}

export function loadOutlets() {
  return loadOutletFile().outlets || [];
}

// The beats the file defines: space, ai, crypto, local and so on.
export function knownBeats(file = loadOutletFile()) {
  return Object.keys(file.beats || {});
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

// True when host is one of the domains or a subdomain of one.
function onDomains(host, domains) {
  return listOf(domains).some(domain => host === domain || host.endsWith('.' + domain));
}

// What is wrong with one outlet, as short sentences. An empty list means it is fine.
export function outletProblems(outlet, beats = knownBeats()) {
  if (!outlet || typeof outlet !== 'object' || Array.isArray(outlet)) return ['it is not an object'];
  const problems = [];
  for (const key of Object.keys(outlet)) if (!FIELDS.has(key)) problems.push(`"${key}" is not a field an outlet has`);
  if (typeof outlet.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(outlet.id)) problems.push('id must be lower case letters, digits and dashes');
  if (typeof outlet.name !== 'string' || !outlet.name.trim()) problems.push('name is missing');

  if (!listOf(outlet.domains).length) problems.push('domains is missing');
  for (const domain of listOf(outlet.domains)) {
    if (typeof domain !== 'string' || !DOMAIN.test(domain) || domain.startsWith('www.')) problems.push(`"${domain}" is not a plain lower-case domain without www.`);
  }

  // The parts of the site the outlet does not write. Each sits on the outlet's own
  // domains. A bare host may not be a whole listed domain: remove the domain instead.
  if (outlet.exclude != null && !Array.isArray(outlet.exclude)) problems.push('exclude must be a list');
  for (const entry of listOf(outlet.exclude)) {
    const host = typeof entry === 'string' ? entry.split('/')[0] : '';
    if (typeof entry !== 'string' || !EXCLUDE.test(entry) || host.startsWith('www.')) problems.push(`exclude "${entry}" is not a host, or a host and a path ending in /`);
    else if (!onDomains(host, outlet.domains)) problems.push(`exclude "${entry}" is not on the outlet's domains`);
    else if (!entry.includes('/') && listOf(outlet.domains).includes(entry)) problems.push(`exclude "${entry}" is a whole listed domain; remove the domain instead`);
  }

  // The country, the languages, or both.
  if (outlet.country == null && outlet.languages == null) problems.push('needs a country or languages');
  if (outlet.country != null && (typeof outlet.country !== 'string' || !COUNTRY.test(outlet.country))) problems.push(`"${outlet.country}" is not a country code or INT`);
  if (outlet.languages != null) {
    if (!listOf(outlet.languages).length) problems.push('languages is empty');
    for (const language of listOf(outlet.languages)) if (typeof language !== 'string' || !LANGUAGE.test(language)) problems.push(`"${language}" is not a two-letter language code`);
  }

  const outletBeats = listOf(outlet.beats);
  if (!outletBeats.length) problems.push('beats is missing');
  for (const beat of outletBeats) if (!beats.includes(beat)) problems.push(`"${beat}" is not a known beat`);
  if (new Set(outletBeats).size !== outletBeats.length) problems.push('a beat is listed twice');
  if (outlet.region != null && (typeof outlet.region !== 'string' || !outlet.region.trim())) problems.push('region is empty');
  if (outletBeats.includes('local') && !outlet.region) problems.push('a local outlet needs a region');

  if (!OUTLET_TYPES.includes(outlet.type)) problems.push(`"${outlet.type}" is not a known type`);

  // A feed must be https and on the outlet's own domains, so its stories are the outlet's.
  if (outlet.feeds != null && !Array.isArray(outlet.feeds)) problems.push('feeds must be a list');
  for (const feed of listOf(outlet.feeds)) {
    const address = webAddress(feed);
    const host = address ? address.hostname.toLowerCase().replace(/^www\./, '') : '';
    if (!address || address.protocol !== 'https:') problems.push(`feed "${feed}" is not an https address`);
    else if (!onDomains(host, outlet.domains)) problems.push(`feed "${feed}" is not on the outlet's domains`);
  }

  if (outlet.x_handles != null && !Array.isArray(outlet.x_handles)) problems.push('x_handles must be a list');
  for (const handle of listOf(outlet.x_handles)) if (typeof handle !== 'string' || !HANDLE.test(handle)) problems.push(`"${handle}" is not an X handle (no @, at most 15 letters, digits or _)`);
  return problems;
}

// Every domain on the list, clean, sorted and once each.
export function listedDomains(outlets = loadOutlets()) {
  return mergeDomains(...outlets.map(outlet => outlet.domains));
}

// Every excluded part of a listed site, sorted and once each. The door
// (checker/trust.js) drops a page there.
export function excludedAddresses(outlets = loadOutlets()) {
  return [...new Set(outlets.flatMap(outlet => listOf(outlet.exclude)))].sort();
}

// Every X account on the list, as the door's source key (checker/trust.js):
// x.com/spacex. A post from one of these passes the door as listed.
export function listedHandles(outlets = loadOutlets()) {
  return [...new Set(outlets.flatMap(outlet => listOf(outlet.x_handles)).map(handle => `x.com/${String(handle).toLowerCase()}`))].sort();
}

let blocklist = null;

// sources/blocklist.json: sites that are always dropped, before the AI source
// judge is asked. Read once.
export function loadBlocklist() {
  if (!blocklist) blocklist = JSON.parse(fs.readFileSync(BLOCKLIST_FILE, 'utf8'));
  return blocklist;
}

// The blocked domains, clean, sorted and once each.
export function blockedDomains(file = loadBlocklist()) {
  return mergeDomains(listOf(file.blocked).map(entry => entry && entry.domain));
}

// The outlets that cover a beat, in file order. language keeps only outlets
// that publish in it. country keeps outlets from that country, plus the
// international ones (INT) and the EU's own bodies (EU).
export function outletsForBeat(beat, { language, country, outlets = loadOutlets() } = {}) {
  const wanted = String(beat || '').trim().toLowerCase();
  if (!wanted) return [];
  return outlets.filter(outlet => listOf(outlet.beats).includes(wanted)
    && (!language || listOf(outlet.languages).includes(language))
    && (!country || [country, 'INT', 'EU'].includes(outlet.country)));
}
