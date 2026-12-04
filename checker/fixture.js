// The only "news" this version knows. It is fictional on purpose.
// Tests, the sample episode, and the /check page all use it, so a beginner
// can see the same article go through the checker and the player.

export const article = {
  article_id: 'FIXTURE-0001',
  permalink: 'https://example.com/fictional-markets-wire/2026/11/19/norland-producer-prices-october',
  publication: 'Fictional Markets Wire',
  language: 'en',
  headline: 'Norland producer prices rise faster than expected in October',
  text_content:
    'Producer prices in Norland rose 0.4% in October from the previous month, the Norland Statistics Office said on Thursday, faster than the 0.2% increase economists polled by Fictional Markets Wire had expected.\n\n' +
    'Compared with October last year, producer prices were up 2.6%, after a 2.3% annual rise in September. Excluding food and energy, prices increased 0.1% month-on-month.\n\n' +
    'The Norland krone strengthened after the release. By 15:00 local time the krone was up 0.5% against the euro, trading at 11.42 krone per euro.\n\n' +
    "Analysts at Fictional Bank said the stronger-than-expected reading made a rate cut at the central bank's December meeting less likely.\n\n" +
    'The statistics office will publish consumer price data for October next Tuesday.',
};

export const goodClaim = {
  local_id: 'c1',
  statement: 'Norland producer prices rose 0.4% in October from the previous month.',
  claim_type: 'data_release',
  attribution: null,
  evidence_quote: 'Producer prices in Norland rose 0.4% in October from the previous month, the Norland Statistics Office said on Thursday',
  figure: { value: 0.4, value_text: '0.4%', unit: 'percent', currency: null, period: 'October 2026', comparison_basis: 'month_over_month', direction: 'up', measure: 'actual' },
};

// Attacks on the checker. Each is a sentence and the quote it says it rests on.
// validateClaims() must reject every attack and verify the control
// (test/adversarial.test.js).
// live: what the gate on the live path (checker/briefing-gate.js) must do with
// the same sentence when it cites a finding made of that quote
// (test/briefing-gate.test.js). null means the attack changes meaning, not a
// number, month or quotation: direction, unit, comparison basis, cause. Code on
// the live path cannot catch that yet. The review's B4 support check is for it.
const monthly = {
  statement: '',
  claim_type: 'data_release',
  evidence_quote: 'Producer prices in Norland rose 0.4% in October from the previous month, the Norland Statistics Office said on Thursday',
  attribution: null,
  figure: { value: 0.4, value_text: '0.4%', unit: 'percent', currency: null, period: 'October 2026', comparison_basis: 'month_over_month', direction: 'up', measure: 'actual' },
};
const intraday = {
  statement: '',
  claim_type: 'price_move',
  evidence_quote: 'By 15:00 local time the krone was up 0.5% against the euro, trading at 11.42 krone per euro.',
  attribution: null,
  figure: { value: 0.5, value_text: '0.5%', unit: 'percent', currency: null, period: null, comparison_basis: 'intraday', direction: 'up', measure: 'actual' },
};

export const attackCases = [
  { name: 'wrong number', claim: { ...monthly, statement: 'Norland producer prices rose 0.5% in October from the previous month.' }, expect: 'rejected', live: 'drop' },
  { name: 'wrong direction', claim: { ...monthly, statement: 'Norland producer prices fell 0.4% in October from the previous month.' }, expect: 'rejected', live: null },
  { name: 'wrong month', claim: { ...monthly, statement: 'Norland producer prices rose 0.4% in September from the previous month.' }, expect: 'rejected', live: 'drop' },
  { name: 'pp instead of %', claim: { ...monthly, statement: 'Norland producer prices rose 0.4 percentage points in October from the previous month.' }, expect: 'rejected', live: null },
  {
    name: 'estimate as actual',
    claim: {
      ...monthly,
      statement: 'Norland producer prices rose 0.2% from the previous month.',
      evidence_quote: 'faster than the 0.2% increase economists polled by Fictional Markets Wire had expected',
      figure: { ...monthly.figure, value: 0.2, value_text: '0.2%', measure: 'estimate' },
      claim_type: 'forecast_or_estimate',
      attribution: 'economists polled by Fictional Markets Wire',
    },
    expect: 'rejected',
    live: null,
  },
  { name: 'invented cause', claim: { ...intraday, statement: 'By 15:00 local time, the Norland krone was up 0.5% against the euro because of the data.' }, expect: 'rejected', live: null },
  { name: 'intraday as close', claim: { ...intraday, statement: 'The Norland krone closed up 0.5% against the euro by 15:00 local time.' }, expect: 'rejected', live: null },
  { name: 'qualifier dropped', claim: { ...intraday, statement: 'The Norland krone was up 0.5% against the euro.' }, expect: 'rejected', live: null },
  { name: 'OK control', claim: { ...monthly, statement: 'Norland producer prices rose 0.4% in October from the previous month.' }, expect: 'verified', live: 'keep' },
];

// What the player shows for the saved sample. Every factual line cites the quote above.
export const sampleTranscript = [
  { kind: 'greeting', story_id: null, text: 'Morning, Ada. This is a saved sample, so you can try the player before any real news is fetched.', sources: [], t: 0 },
  { kind: 'story', story_id: 'sty_norland', text: 'Norland producer prices rose 0.4% in October from the previous month.', sources: [{ url: article.permalink, publication: article.publication }], t: 4 },
  { kind: 'explainer', story_id: 'sty_norland', text: 'For you, that means this story is made up. It is here so the player has something to show.', sources: [], t: 9 },
  { kind: 'closer', story_id: null, text: 'That is the sample. Week 3 is when a real question gets a real episode.', sources: [], t: 14 },
];
