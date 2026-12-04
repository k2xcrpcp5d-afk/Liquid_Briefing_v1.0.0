// R1: the big vetted outlet list (sources/outlets.json).
// No network: these tests only read files in the repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { domainAllowed, exclusionFor, untrustedReason } from '../checker/trust.js';
import { OUTLET_TYPES, excludedAddresses, knownBeats, listedDomains, loadOutletFile, loadOutlets, outletProblems, outletsForBeat } from '../server/pipeline/outlets.js';
import { allDomains, loadRegistry } from '../server/pipeline/registry.js';
import { loadTopicShelves, loadTrustedDomains } from '../server/pipeline/scout.js';

const outlets = loadOutlets();
const ids = list => list.map(outlet => outlet.id);

// Every outlet on the older lists, with its feeds: the country shelves and the topic shelves.
function oldOutlets() {
  const fromRegistry = loadRegistry().slices.flatMap(slice => slice.outlets);
  const fromShelves = loadTopicShelves().flatMap(shelf => shelf.outlets);
  return [...fromRegistry, ...fromShelves];
}

test('the list has several hundred outlets, and every one is well formed', () => {
  const file = loadOutletFile();
  assert.ok(outlets.length >= 300, `only ${outlets.length} outlets`);
  for (const outlet of outlets) assert.deepEqual(outletProblems(outlet), [], outlet && outlet.id);
  // The file explains exactly the six types the code knows.
  assert.deepEqual(Object.keys(file.types).sort(), [...OUTLET_TYPES].sort());
  // It says who made it and that people still have to check it.
  assert.match(file.made_by, /Claude Code generated this list from its own knowledge/);
  assert.match(file.made_by, /review/);
});

test('the schema check catches a broken entry', () => {
  const broken = {
    id: 'Bad Id', name: '', domain: 'typo.example', domains: ['WWW.Example.com', 'example.com/news'],
    country: 'Germany', languages: ['eng'], beats: ['space', 'spaceflight', 'space', 'local'],
    type: 'blog', feeds: ['http://example.com/feed', 'https://elsewhere.example/feed'], x_handles: ['@SpaceX', 'a_handle_far_too_long'],
  };
  const problems = outletProblems(broken).join('\n');
  for (const expected of [
    /"domain" is not a field/, /id must be/, /name is missing/, /"WWW.Example.com" is not a plain/, /"example.com\/news" is not a plain/,
    /"Germany" is not a country code/, /"eng" is not a two-letter/, /"spaceflight" is not a known beat/, /listed twice/,
    /local outlet needs a region/, /"blog" is not a known type/, /"http:\/\/example.com\/feed" is not an https/,
    /"https:\/\/elsewhere.example\/feed" is not on the outlet's domains/, /"@SpaceX" is not an X handle/, /"a_handle_far_too_long" is not an X handle/,
  ]) assert.match(problems, expected);
  assert.deepEqual(outletProblems({ id: 'x', name: 'X', domains: ['x.example'], beats: ['space'], type: 'news' }), ['needs a country or languages']);
  assert.deepEqual(outletProblems(null), ['it is not an object']);

  // An exclusion is a host, or a host and a folder, on the outlet's own domains.
  const base = { id: 'x', name: 'X', domains: ['x.example'], country: 'INT', beats: ['space'], type: 'news' };
  assert.deepEqual(outletProblems({ ...base, exclude: ['forum.x.example', 'x.example/forum/', 'x.example/news/press-release/'] }), []);
  const excludeProblems = outletProblems({ ...base, exclude: ['Forum.X.example', 'x.example/forum', 'www.x.example', 'forum.elsewhere.example', 'x.example', 7] }).join('\n');
  for (const expected of [
    /exclude "Forum.X.example" is not a host/, /exclude "x.example\/forum" is not a host/, /exclude "www.x.example" is not a host/,
    /exclude "forum.elsewhere.example" is not on the outlet's domains/, /exclude "x.example" is a whole listed domain/, /exclude "7" is not a host/,
  ]) assert.match(excludeProblems, expected);
  assert.deepEqual(outletProblems({ ...base, exclude: 'forum.x.example' }), ['exclude must be a list']);
});

test('no domain, id or X handle is listed twice', () => {
  const seen = new Map();
  for (const outlet of outlets) {
    for (const domain of outlet.domains) {
      assert.equal(seen.has(domain), false, `${domain} is on ${seen.get(domain)} and ${outlet.id}`);
      seen.set(domain, outlet.id);
    }
  }
  assert.equal(new Set(ids(outlets)).size, outlets.length);
  const handles = outlets.flatMap(outlet => (outlet.x_handles || []).map(handle => handle.toLowerCase()));
  assert.equal(new Set(handles).size, handles.length);
});

test('every domain vetted before is still on the list, and every checked feed is kept', () => {
  const listed = new Set(listedDomains());
  const before = [
    ...loadTrustedDomains(),
    ...allDomains(loadRegistry()),
    ...loadTopicShelves().flatMap(shelf => shelf.outlets.flatMap(outlet => outlet.domains)),
  ];
  assert.ok(before.length >= 40);
  for (const domain of before) assert.ok(listed.has(domain), `${domain} was vetted before and is missing now`);
  // The feeds checked on 2 December 2026 sit on the outlet that owns their domain.
  for (const old of oldOutlets()) {
    const owner = outlets.find(outlet => outlet.domains.includes(old.domains[0]));
    for (const feed of old.feeds) assert.ok((owner.feeds || []).includes(feed), `${old.name}: ${feed}`);
  }
});

test('the list never vouches for a whole platform where anyone can publish', () => {
  const listed = listedDomains();
  // A domain on the list trusts every page under it. These hold pages that the
  // owner did not write, so only a newsroom host such as blog.google may be listed.
  const platforms = ['x.com', 'twitter.com', 'youtube.com', 'facebook.com', 'instagram.com', 'tiktok.com', 'linkedin.com',
    'reddit.com', 'medium.com', 'substack.com', 'wordpress.com', 'blogspot.com', 'github.com', 'wikipedia.org',
    'google.com', 'apple.com', 'amazon.com', 'microsoft.com', 'yahoo.com', 'msn.com'];
  for (const platform of platforms) assert.equal(domainAllowed(`https://${platform}/some/page`, listed), false, platform);
  // Google News only forwards the reader. The door checks the outlet behind it instead.
  assert.equal(domainAllowed('https://news.google.com/rss/articles/abc', listed), false);
  // Newsroom hosts of big companies are listed on their own.
  assert.equal(domainAllowed('https://blog.google/technology/ai/', listed), true);
  assert.equal(domainAllowed('https://news.microsoft.com/source/', listed), true);
});

test('forums, reader blogs and press-release sections of listed sites are cut out, and nothing more', () => {
  const excluded = excludedAddresses();
  const listed = listedDomains();
  assert.ok(excluded.length >= 40, `only ${excluded.length} exclusions`);
  for (const entry of excluded) {
    // Each sits on a listed site...
    assert.ok(domainAllowed(`https://${entry}`, listed), entry);
    // ...and never takes a whole listed domain away, such as ec.europa.eu under europa.eu.
    if (!entry.includes('/')) for (const domain of listed) assert.ok(domain !== entry && !domain.endsWith('.' + entry), `${entry} removes ${domain}`);
  }
  // No feed checked on 2 December 2026 sits in an excluded part.
  for (const outlet of outlets) for (const feed of outlet.feeds || []) assert.equal(exclusionFor(feed, excluded), '', feed);
  // With the real list: the forum and the reader blogs are out, the newsroom is in.
  const door = (source_url, publisher_url) => untrustedReason({ source_url, publisher_url }, listed, excluded);
  assert.match(door('https://www.heise.de/forum/heise-online/thread-1/'), /heise\.de\/forum\//);
  assert.equal(door('https://www.heise.de/news/Starship-1.html'), '');
  assert.match(door('https://arstechnica.com/civis/threads/starship.1/'), /arstechnica\.com\/civis\//);
  assert.equal(door('https://arstechnica.com/space/2026/12/starship/'), '');
  assert.match(door('https://forums.macrumors.com/threads/1/'), /forums\.macrumors\.com/);
  assert.match(door('https://news.google.com/rss/articles/x', 'https://blogs.timesofisrael.com'), /blogs\.timesofisrael\.com/);
  assert.match(door('https://www.bloomberg.com/press-releases/2026-12-03/a-company-says'), /bloomberg\.com\/press-releases\//);
  assert.match(door('https://www.sec.gov/Archives/edgar/data/1/filing.htm'), /sec\.gov\/archives\/edgar\//);
  assert.equal(door('https://www.sec.gov/newsroom/press-releases/2026-1'), '');
});

test('every beat has outlets, and a lookup by beat finds the right desks', () => {
  for (const beat of knownBeats()) assert.ok(outletsForBeat(beat).length >= 5, `${beat} has fewer than 5 outlets`);
  const space = ids(outletsForBeat('space'));
  for (const id of ['spacenews', 'spaceflight-now', 'nasa', 'esa', 'spacex']) assert.ok(space.includes(id), id);
  assert.equal(space.includes('kicker'), false);
  assert.deepEqual(ids(outletsForBeat(' SPACE ')), space);
  // Language narrows it: German space coverage.
  const german = outletsForBeat('space', { language: 'de' });
  assert.ok(ids(german).includes('dlr') && ids(german).includes('spektrum'), ids(german).join(', '));
  assert.ok(german.every(outlet => outlet.languages.includes('de')));
  // Country narrows it, and keeps the international outlets.
  const hamburg = outletsForBeat('local', { country: 'DE' });
  assert.ok(ids(hamburg).includes('abendblatt') && ids(hamburg).includes('ndr'));
  assert.equal(ids(hamburg).includes('at5'), false);
  assert.ok(hamburg.every(outlet => outlet.region));
  assert.ok(ids(outletsForBeat('local', { country: 'NL' })).includes('at5'));
  assert.ok(ids(outletsForBeat('finance', { country: 'DE' })).includes('ecb'), 'the EU\'s own bodies count for every country');
  assert.ok(ids(outletsForBeat('crypto')).includes('coindesk'));
  assert.deepEqual(outletsForBeat('no-such-beat'), []);
  assert.deepEqual(outletsForBeat(''), []);
});
