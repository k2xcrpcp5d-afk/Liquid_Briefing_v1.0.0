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

// What the player shows for the saved sample. Every factual line cites the quote above.
export const sampleTranscript = [
  { kind: 'greeting', story_id: null, text: 'Morning, Ada. This is a saved sample, so you can try the player before any real news is fetched.', sources: [], t: 0 },
  { kind: 'story', story_id: 'sty_norland', text: 'Norland producer prices rose 0.4% in October from the previous month.', sources: [{ url: article.permalink, publication: article.publication }], t: 4 },
  { kind: 'explainer', story_id: 'sty_norland', text: 'For you, that means this story is made up. It is here so the player has something to show.', sources: [], t: 9 },
  { kind: 'closer', story_id: null, text: 'That is the sample. Week 3 is when a real question gets a real episode.', sources: [], t: 14 },
];
