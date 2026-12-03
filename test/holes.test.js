// Three holes from the live-web engine. Each one must be rejected.
// If a future edit "helps" the checker by being looser, these tests fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateClaims } from '../checker/validate.js';
import { reviewSegment } from '../checker/gate.js';
import { article } from '../checker/fixture.js';

const quote = 'Producer prices in Norland rose 0.4% in October from the previous month, the Norland Statistics Office said on Thursday';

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
});

test('a reaction that states news needs a source', () => {
  const verdict = reviewSegment({
    kind: 'reaction',
    text: 'The port is closed today after the storm.',
    claim_ids: [],
  }, {});
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reasons.some(r => /without a verified source/.test(r)), verdict.reasons.join(', '));
});

test('a greeting with no news is still allowed', () => {
  const verdict = reviewSegment({
    kind: 'greeting',
    text: 'Morning, Ada. Here is your briefing.',
    claim_ids: [],
  }, {});
  assert.equal(verdict.ok, true, verdict.reasons.join(', '));
});
