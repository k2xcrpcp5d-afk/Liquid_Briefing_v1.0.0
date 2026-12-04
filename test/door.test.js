// Rework R2: the wide door. A finding from a site that is not on the vetted list
// is no longer dropped. It is kept for the AI source judge, while the clearly
// unusable ones are still dropped: no http(s) link, a blocked site, a link that
// does not lead to the outlet it names, or a platform page that credits nobody.
// No network: these tests only call pure functions and read files in the repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { admitFindings, applyVerdicts, domainAllowed, platformOf, siteOf, sourceCheck, sourceKey } from '../checker/trust.js';
import { blockedDomains, listedDomains, loadBlocklist } from '../server/pipeline/outlets.js';

const LISTED = ['bbc.co.uk', 'bbc.com', 'spacenews.com', 'heise.de'];
const BLOCKED = ['theonion.com', 'reddit.com'];
const LISTS = { listed: LISTED, excluded: ['heise.de/forum/'], blocked: BLOCKED, handles: ['x.com/spacex'] };

const finding = (source_url, extra = {}) => ({
  claim_id: `c_${source_url}`,
  statement: 'The launch was moved to Friday because of high winds, the agency said.',
  status: 'verified',
  source_url,
  publication: 'Somebody',
  ...extra,
});

test('a site that is not on the list is kept and marked for the judge, not dropped', () => {
  const dropped = [];
  const kept = admitFindings([
    finding('https://www.bbc.co.uk/news/science-1', { publication: 'BBC' }),
    finding('https://www.teslarati.com/tesla-cybercab-austin/', { publication: 'Teslarati' }),
    finding('javascript://bbc.co.uk/%0Aalert(1)'),
  ], LISTS, { onDrop: (claim, reason) => dropped.push(reason) });
  assert.deepEqual(kept.map(claim => [claim.publication, claim.outlet_check, claim.source_key, claim.unverified_outlet]), [
    ['BBC', 'listed', 'bbc.co.uk', false],
    ['Teslarati', 'pending', 'teslarati.com', false],
  ]);
  assert.deepEqual(dropped, ['its link is not an http(s) address']);
  // The strict A1 door is still there, for UNLISTED_SOURCES=drop.
  const strict = admitFindings([finding('https://www.teslarati.com/x')], LISTS, { unlisted: 'drop', onDrop: (claim, reason) => dropped.push(reason) });
  assert.deepEqual(strict, []);
  assert.match(dropped.at(-1), /teslarati\.com is not on the trusted list/);
});

test('the clearly unusable is still dropped, for listed and unlisted outlets alike', () => {
  const reason = (url, extra) => sourceCheck(finding(url, extra), LISTS).reason;
  const status = (url, extra) => sourceCheck(finding(url, extra), LISTS).status;
  // A blocked site, and its subdomains, before anyone is asked.
  assert.match(reason('https://www.theonion.com/some-story'), /theonion\.com is on the blocklist/);
  assert.match(reason('https://local.theonion.com/x'), /theonion\.com is on the blocklist/);
  assert.match(reason('https://news.google.com/rss/articles/x', { publisher_url: 'https://www.reddit.com' }), /reddit\.com is on the blocklist/);
  // The link must still lead to the outlet it names: its own site, a listed site, or Google News.
  assert.match(reason('https://evil.example/x', { publisher_url: 'https://www.teslarati.com' }), /link goes to evil\.example/);
  assert.equal(status('https://www.teslarati.com/x', { publisher_url: 'https://teslarati.com' }), 'unlisted');
  assert.equal(status('https://news.google.com/rss/articles/x', { publisher_url: 'https://www.teslarati.com' }), 'unlisted');
  // A Google News item that names no outlet tells us nothing about who wrote it.
  assert.match(reason('https://news.google.com/rss/articles/x'), /only forwards to an outlet it does not name/);
  // The excluded parts of listed sites stay out.
  assert.match(reason('https://www.heise.de/forum/thread-1/'), /heise\.de\/forum\//);
});

test('on an open platform the account is the source, and a page that names no account is dropped', () => {
  assert.equal(sourceKey('https://x.com/SpaceX/status/1'), 'x.com/spacex');
  assert.equal(sourceKey('https://twitter.com/SpaceX/status/1'), 'x.com/spacex');
  assert.equal(sourceKey('https://mobile.twitter.com/elonmusk/status/2'), 'x.com/elonmusk');
  assert.equal(sourceKey('https://www.youtube.com/@NASA/videos'), 'youtube.com/nasa');
  assert.equal(sourceKey('https://m.youtube.com/channel/UC123/videos'), 'youtube.com/channel/uc123');
  assert.equal(sourceKey('https://www.linkedin.com/company/esa/posts'), 'linkedin.com/company/esa');
  assert.equal(sourceKey('https://bsky.app/profile/nasa.gov/post/3k'), 'bsky.app/profile/nasa.gov');
  assert.equal(sourceKey('https://www.teslarati.com/a/b'), 'teslarati.com');
  // A newsroom on a company domain is not a platform page.
  assert.equal(platformOf('about.fb.com'), '');
  assert.equal(platformOf('www.facebook.com'), 'facebook.com');
  for (const url of ['https://www.youtube.com/watch?v=abc', 'https://youtu.be/abc', 'https://x.com/i/web/status/1', 'https://www.facebook.com/permalink.php?id=1', 'https://www.instagram.com/p/abc/']) {
    assert.match(sourceCheck(finding(url), LISTS).reason, /names no account/, url);
  }
  // A listed account (an outlet's x_handles) is listed. Any other account goes to the judge.
  assert.equal(sourceCheck(finding('https://x.com/SpaceX/status/1'), LISTS).status, 'listed');
  const other = sourceCheck(finding('https://x.com/someone/status/1'), LISTS);
  assert.deepEqual([other.status, other.source], ['unlisted', 'x.com/someone']);
});

test('verdicts settle the pending findings: block drops, ok is judged, the rest is unverified', () => {
  const admitted = admitFindings([
    finding('https://www.bbc.co.uk/news/1', { publication: 'BBC' }),
    finding('https://www.teslarati.com/1', { publication: 'Teslarati' }),
    finding('https://junk.example/1', { publication: 'Junk' }),
    finding('https://unknown.example/1', { publication: 'Unknown' }),
    finding('https://quiet.example/1', { publication: 'Quiet' }),
  ], LISTS);
  const dropped = [];
  const verdicts = new Map([
    ['teslarati.com', { verdict: 'ok', reason: 'An established site about Tesla.' }],
    ['junk.example', { verdict: 'block', reason: 'A content farm.' }],
    ['unknown.example', { verdict: 'unsure', reason: 'Not known.' }],
  ]);
  const settled = applyVerdicts(admitted, verdicts, { onDrop: (claim, reason) => dropped.push(reason) });
  assert.deepEqual(settled.map(claim => [claim.publication, claim.outlet_check, claim.unverified_outlet]), [
    ['BBC', 'listed', false],
    ['Teslarati', 'judged', false],
    ['Unknown', 'unverified', true],
    ['Quiet', 'unverified', true],
  ]);
  assert.deepEqual(dropped, ['the source judge blocked junk.example: A content farm.']);
  // A settled finding keeps its mark when it passes the door again.
  assert.deepEqual(admitFindings(settled, LISTS).map(claim => claim.outlet_check), ['listed', 'judged', 'unverified', 'unverified']);
  // With no verdicts at all, for example after a timeout, nothing is dropped and the rest is unverified.
  assert.deepEqual(applyVerdicts(admitted, new Map()).map(claim => claim.outlet_check), ['listed', 'unverified', 'unverified', 'unverified', 'unverified']);
});

test('the blocklist is short, explains every entry, and blocks nothing on the vetted list', () => {
  const file = loadBlocklist();
  const blocked = blockedDomains();
  assert.match(file.made_by, /Claude Code wrote this list from its own knowledge/);
  assert.ok(blocked.length >= 10 && blocked.length <= 60, `${blocked.length} entries`);
  for (const entry of file.blocked) {
    assert.match(entry.domain, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/, entry.domain);
    assert.ok(String(entry.why || '').length > 3, entry.domain);
  }
  assert.equal(new Set(blocked).size, file.blocked.length, 'no domain twice');
  const listed = listedDomains();
  for (const domain of blocked) {
    assert.equal(domainAllowed(`https://${domain}/`, listed), false, `${domain} is blocked and listed`);
    assert.equal(listed.some(entry => blockedBy(entry, domain)), false, `${domain} would block a listed domain`);
  }
  assert.equal(siteOf('news.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(siteOf('edition.cnn.com'), 'cnn.com');
});

function blockedBy(listedDomain, blockedDomain) {
  return listedDomain === blockedDomain || listedDomain.endsWith(`.${blockedDomain}`);
}
