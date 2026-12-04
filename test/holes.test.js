// Three holes from the live-web engine. Each one must be rejected.
// If a future edit "helps" the checker by being looser, these tests fail.
// Where a hole applies to the live path, the same case also runs against the
// gate that decides what is spoken (checker/briefing-gate.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateClaims } from '../checker/validate.js';
import { reviewSegment } from '../checker/gate.js';
import { reviewBriefingLine } from '../checker/briefing-gate.js';
import { article } from '../checker/fixture.js';

const quote = 'Producer prices in Norland rose 0.4% in October from the previous month, the Norland Statistics Office said on Thursday';
const asFinding = (id, text) => ({ claim_id: id, status: 'verified', statement: text, language: 'en', source_url: `https://example.com/${id}`, publication: 'Fictional Markets Wire', internal: { evidence_quote: text } });

// The live path reads no article page, so a quote is not compared with one.
// That is the review's A3. This hole has no live-gate case yet.
test('paraphrased quote is not evidence', () => {
  const [out] = validateClaims(article, [{
    statement: 'Norland producer prices rose 0.4% in October from the previous month.',
    evidence_quote: 'Producer prices climbed by 0.4 percent during October versus the prior month, officials said on Thursday',
    claim_type: 'data_release',
    figure: { value: 0.4, value_text: '0.4%', unit: 'percent', comparison_basis: 'month_over_month', direction: 'up', measure: 'actual' },
  }]);
  assert.equal(out.status, 'rejected');
  assert.ok(out.errors.includes('evidence_not_found_in_article'), out.errors.join(', '));
});

test('a number from another paragraph does not verify the sentence', () => {
  // 2.6% really is in the article, in the second paragraph.
  // The quote is the first paragraph, which says 0.4%. That must not pass.
  const [out] = validateClaims(article, [{
    statement: 'Norland producer prices rose 2.6% in October from the previous month.',
    evidence_quote: quote,
    claim_type: 'data_release',
    figure: { value: 2.6, value_text: '2.6%', unit: 'percent', comparison_basis: 'month_over_month', direction: 'up', measure: 'actual' },
  }]);
  assert.equal(out.status, 'rejected');
  assert.ok(out.errors.some(e => e.startsWith('statement_number_not_in_evidence')), out.errors.join(', '));
  // The live gate: the line cites the 0.4% finding. 2.6% is in another finding, which does not count.
  const second = asFinding('c2', article.text_content.split('\n\n')[1]);
  const live = reviewBriefingLine({
    kind: 'finding',
    text: 'Norland producer prices rose 2.6% in October from the previous month.',
    claim_ids: ['c1'],
  }, { claimsById: { c1: asFinding('c1', quote), c2: second }, language: 'en' });
  assert.equal(live.ok, false);
  assert.ok(live.reasons.some(r => r.startsWith('number not in the findings it cites')), live.reasons.join(', '));
});

test('a reaction that states news needs a source', () => {
  const segment = {
    kind: 'reaction',
    text: 'The port is closed today after the storm.',
    claim_ids: [],
  };
  const verdict = reviewSegment(segment, {});
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reasons.some(r => /without a verified source/.test(r)), verdict.reasons.join(', '));
  const live = reviewBriefingLine(segment, { language: 'en' });
  assert.equal(live.ok, false);
  assert.ok(live.reasons.includes('news in host talk, with no finding behind it'), live.reasons.join(', '));
});

test('a greeting with no news is still allowed', () => {
  const segment = {
    kind: 'greeting',
    text: 'Morning, Ada. Here is your briefing.',
    claim_ids: [],
  };
  const verdict = reviewSegment(segment, {});
  assert.equal(verdict.ok, true, verdict.reasons.join(', '));
  const live = reviewBriefingLine(segment, { language: 'en', names: ['Ada'] });
  assert.equal(live.ok, true, live.reasons.join(', '));
});
