// A1: one trusted-domain door for every finding.
// No network: every fetch below is a canned reply.
import test from 'node:test';
import assert from 'node:assert/strict';
import { domainAllowed, keepTrusted, mergeDomains, untrustedReason, webAddress } from '../checker/trust.js';

const TRUSTED = ['bbc.co.uk', 'bbc.com', 'spacenews.com', 'tagesschau.de'];

const finding = (source_url, extra = {}) => ({
  claim_id: `c_${source_url}`,
  statement: 'The flight test ended with a splashdown in the ocean, the company said.',
  status: 'verified',
  source_url,
  publication: 'Somebody',
  ...extra,
});

test('a trusted finding passes the door and an untrusted one is dropped', () => {
  const dropped = [];
  const kept = keepTrusted([
    finding('https://www.bbc.co.uk/news/science-1'),
    finding('https://news.bbc.co.uk/2/hi/science'),
    finding('https://evil.example/story'),
    finding('https://evilbbc.co.uk/story'),
    finding('https://bbc.co.uk.evil.example/story'),
  ], TRUSTED, { onDrop: (claim, reason) => dropped.push(reason) });
  assert.deepEqual(kept.map(claim => claim.source_url), ['https://www.bbc.co.uk/news/science-1', 'https://news.bbc.co.uk/2/hi/science']);
  assert.equal(dropped.length, 3);
  assert.ok(dropped.some(reason => /evil\.example is not on the trusted list/.test(reason)));
});

test('a javascript: address is dropped, even when its host looks trusted', () => {
  const sneaky = 'javascript://bbc.co.uk/%0Aalert(document.cookie)';
  // The URL parser really does see bbc.co.uk as the host here. Only the scheme check stops it.
  assert.equal(new URL(sneaky).hostname, 'bbc.co.uk');
  assert.equal(webAddress(sneaky), null);
  for (const bad of [sneaky, 'javascript:alert(1)', 'data:text/html,hi', ' java\tscript:alert(1)', 'mailto:a@bbc.co.uk', '', null, 'bbc.co.uk/news']) {
    assert.equal(keepTrusted([finding(bad)], TRUSTED).length, 0, String(bad));
  }
  assert.match(untrustedReason(finding(sneaky), TRUSTED), /not an http\(s\) address/);
});

test('a Google News finding is checked by the outlet address, not the redirect', () => {
  const redirect = 'https://news.google.com/rss/articles/CBMiabc?oc=5';
  const bbc = finding(redirect, { publisher_url: 'https://www.bbc.com' });
  const evil = finding(redirect, { publisher_url: 'https://evil.example' });
  const noOutlet = finding(redirect);
  assert.equal(keepTrusted([bbc], TRUSTED).length, 1);
  assert.equal(keepTrusted([evil], TRUSTED).length, 0);
  // Without a <source url> there is nothing trusted to check, so it is dropped.
  assert.equal(keepTrusted([noOutlet], TRUSTED).length, 0);
  // A trusted outlet name does not carry a link to some other site through the door.
  const elsewhere = finding('https://evil.example/story', { publisher_url: 'https://www.bbc.com' });
  assert.match(untrustedReason(elsewhere, TRUSTED), /link goes to evil\.example/);
  assert.equal(keepTrusted([finding(redirect, { publisher_url: 'javascript:alert(1)' })], TRUSTED).length, 0);
});

test('with no trusted list the door keeps nothing', () => {
  assert.equal(keepTrusted([finding('https://www.bbc.co.uk/news/1')], []).length, 0);
  assert.equal(keepTrusted([finding('https://www.bbc.co.uk/news/1')], undefined).length, 0);
});

test('the vetted lists merge into one clean list', () => {
  const merged = mergeDomains(['BBC.co.uk', 'www.spacenews.com'], new Set(['bbc.co.uk', 'nasa.gov.']), ['', 'not a domain', 'localhost', null]);
  assert.deepEqual(merged, ['bbc.co.uk', 'nasa.gov', 'spacenews.com']);
  assert.equal(domainAllowed('https://www.nasa.gov/news', merged), true);
  assert.equal(domainAllowed('https://nasa.gov.evil.example/news', merged), false);
});
