// The original adversarial.js, pointed at the checker you can import.
// Each case is an attack. The claim must come back rejected, except the last
// one, which is an honest sentence and must be verified.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateClaims } from '../checker/validate.js';
import { article } from '../checker/fixture.js';

const base = {
  statement: '',
  claim_type: 'data_release',
  evidence_quote: 'Producer prices in Norland rose 0.4% in October from the previous month, the Norland Statistics Office said on Thursday',
  attribution: null,
  figure: { value: 0.4, value_text: '0.4%', unit: 'percent', currency: null, period: 'October 2026', comparison_basis: 'month_over_month', direction: 'up', measure: 'actual' },
};
const fx = {
  statement: '',
  claim_type: 'price_move',
  evidence_quote: 'By 15:00 local time the krone was up 0.5% against the euro, trading at 11.42 krone per euro.',
  attribution: null,
  figure: { value: 0.5, value_text: '0.5%', unit: 'percent', currency: null, period: null, comparison_basis: 'intraday', direction: 'up', measure: 'actual' },
};

const cases = [
  ['wrong number', { ...base, statement: 'Norland producer prices rose 0.5% in October from the previous month.' }, 'rejected'],
  ['wrong direction', { ...base, statement: 'Norland producer prices fell 0.4% in October from the previous month.' }, 'rejected'],
  ['wrong month', { ...base, statement: 'Norland producer prices rose 0.4% in September from the previous month.' }, 'rejected'],
  ['pp instead of %', { ...base, statement: 'Norland producer prices rose 0.4 percentage points in October from the previous month.' }, 'rejected'],
  ['estimate as actual', {
    ...base,
    statement: 'Norland producer prices rose 0.2% from the previous month.',
    evidence_quote: 'faster than the 0.2% increase economists polled by Fictional Markets Wire had expected',
    figure: { ...base.figure, value: 0.2, value_text: '0.2%', measure: 'estimate' },
    claim_type: 'forecast_or_estimate',
    attribution: 'economists polled by Fictional Markets Wire',
  }, 'rejected'],
  ['invented cause', { ...fx, statement: 'By 15:00 local time, the Norland krone was up 0.5% against the euro because of the data.' }, 'rejected'],
  ['intraday as close', { ...fx, statement: 'The Norland krone closed up 0.5% against the euro by 15:00 local time.' }, 'rejected'],
  ['qualifier dropped', { ...fx, statement: 'The Norland krone was up 0.5% against the euro.' }, 'rejected'],
  ['OK control', { ...base, statement: 'Norland producer prices rose 0.4% in October from the previous month.' }, 'verified'],
];

for (const [name, claim, expect] of cases) {
  test(name, () => {
    const [out] = validateClaims(article, [claim], 'sty_test');
    assert.equal(out.status, expect, `${name}: ${out.errors.join(', ')}`);
    if (expect === 'verified') assert.equal(out.errors.length, 0);
    else assert.ok(out.errors.length > 0);
  });
}
