// The strict claim checker.
// A model may propose a sentence only together with a quote copied from the
// article. This file, not the model, decides whether that sentence may be used.
// A claim is "verified" only when every check below passes. Otherwise it is
// "rejected" and the reason is stored on the claim. Nothing here calls an API.

import { close, extractNumbers, norm, numIn } from './numbers.js';
import { socialLineAttributes } from '../server/pipeline/social.js';

function cyrb53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

// Word lists the code uses. They are deliberately dull: "rose" must match "up",
// and "because" is not allowed unless someone is being quoted.
const L = {
  basis: {
    month_over_month: [/month[- ]on[- ]month/, /month[- ]over[- ]month/, /\bm\/m\b/, /\bmom\b/, /\b(from|than|over|on|versus|vs\.?) (the |a )?(previous|prior|preceding|last) month/, /from a month (earlier|before|ago)/, /\bon the month\b/, /\b(during|in) the month\b/, /\bmonthly\b/, /vormonat/, /monatlich/, /ten opzichte van (de )?vorige maand/, /maand[- ]op[- ]maand/, /op maandbasis/],
    year_over_year: [/year[- ]on[- ]year/, /year[- ]over[- ]year/, /\by\/y\b/, /\byoy\b/, /\bannual(ly|i[sz]ed)?\b/, /\bannual rate\b/, /\b(a|one) year (earlier|ago|before)\b/, /\blast year\b/, /\b(previous|prior) year\b/, /\b(12|twelve)[- ]months?\b/, /\bon the year\b/, /vorjahr/, /jahresvergleich/, /jahresrate/, /jaar[- ]op[- ]jaar/, /op jaarbasis/, /vorig jaar/],
    quarter_over_quarter: [/quarter[- ]on[- ]quarter/, /quarter[- ]over[- ]quarter/, /\bq\/q\b/, /\bqoq\b/, /\b(previous|prior|preceding|last) quarter\b/, /vorquartal/, /kwartaal[- ]op[- ]kwartaal/, /vorig kwartaal/],
    year_to_date: [/year[- ]to[- ]date/, /\bytd\b/, /so far this year/, /since the start of the year/, /seit jahresbeginn/, /sinds (het )?begin van het jaar/],
    intraday: [/\bintraday\b/, /\b(by|at|as of|um|om) \d{1,2}[:.]\d{2}\b/, /\blocal time\b/, /\b(gmt|cet|et|bst|utc)\b/, /\bin (early|late|morning|afternoon|midday|european|asian|us|new york|london) trading\b/, /at the time of writing/, /im (frühen |späten )?handel/, /tijdens de handel/],
    close: [/\bclos(ed|e|ing)\b/, /\bsettled\b/, /schluss/, /schloss/, /\bslot\b/, /\bsloot\b/],
  },
  conflicts: {
    month_over_month: ['year_over_year', 'quarter_over_quarter', 'year_to_date'],
    year_over_year: ['month_over_month', 'quarter_over_quarter', 'year_to_date'],
    quarter_over_quarter: ['month_over_month', 'year_over_year', 'year_to_date'],
    year_to_date: ['month_over_month', 'year_over_year', 'quarter_over_quarter'],
    intraday: ['close'],
    close: ['intraday'],
  },
  up: /\b(rose|rise[sn]?|rising|increas(e|ed|es|ing)|up|gain(ed|s)?|climb(ed|s)?|jump(ed|s)?|higher|advanc(ed|es)|accelerat(ed|es|ing)|strengthen(ed|s)?|grew|grow(n|s|th)?|stieg|gestiegen|steigt|legte zu|höher|gestegen|steeg|stijgt|hoger)\b/,
  down: /\b(fell|fall(s|en|ing)?|declin(e|ed|es|ing)|drop(ped|s)?|down|lower|slipp?(ed|s)?|slid|sank|decreas(e|ed|es|ing)|weaken(ed|s)?|lost|shrank|contract(ed|ion)?|fiel|gefallen|gesunken|niedriger|gedaald|daalde|daalt)\b/,
  unchanged: /\b(unchanged|flat|steady|held|stable|unverändert|stabil|ongewijzigd)\b/,
  estimate: /\b(expect(ed|ation|ations|s)?|forecast(s|ed|ers)?|estimate[sd]?|consensus|projected|anticipated|predicted|polled|survey(ed)?|odds|probabilit(y|ies)|chances?|likelihood|prognose|erwart(et|ung|ungen)|schätzung|wahrscheinlichkeit|verwacht(ing|e)?|raming|kans)\b/,
  percent: /(%|\bper ?cent\b|\bprozent\b|\bprocent\b)/,
  pp: /(percentage[- ]points?|\bpp\b|\bppts?\b|prozentpunkt|procentpunt)/,
  bp: /(basis points?|\bbps?\b|basispunkt|basispunt)/,
  speech: /\b(said|says|according to|told|noted|argued|wrote|expects?|expected|estimated?|believes?|warned|polled)\b/,
  causal: /\b(because|due to|driven by|caused by|thanks to|on the back of|triggered|sparked|fuell?ed by|led to|prompted|weighed on|boosted by|as a result|in response to|amid)\b/,
  speculative: /\b(will|is set to|are set to|likely|could|may|might)\b/,
  advice: /\b(you should|investors should|traders should|should (buy|sell|invest|consider)|consider (buying|selling|adding)|(buy|sell) (now|the dip|signal)|good time to (buy|sell|invest)|worth buying|we recommend|recommend(s|ed)? (buying|selling)|strong (buy|sell)|go (long|short)|take profits?|price target|zacks rank|kaufempfehlung|koopadvies)\b/,
  months: /\b(january|february|march|april|june|july|august|september|october|november|december|januar|februar|märz|mai|juni|juli|oktober|dezember|januari|februari|maart|mei|augustus|oktober)\b/g,
};

const CURRENCY = {
  USD: /(\$|\bus\$|\busd\b|\bdollars?\b)/, EUR: /(€|\beur\b|\beuros?\b)/, GBP: /(£|\bgbp\b|\bpounds?\b|\bsterling\b)/,
  JPY: /(¥|\bjpy\b|\byen\b)/, CHF: /(\bchf\b|\bfrancs?\b)/,
};
const anyMatch = (arr, t) => arr.some(r => r.test(t));
const monthCanon = { januar: 'january', januari: 'january', februar: 'february', februari: 'february', märz: 'march', maart: 'march', mai: 'may', mei: 'may', juni: 'june', juli: 'july', augustus: 'august', oktober: 'october', dezember: 'december' };
// Month names in a text, in English, once each. "May" is left out: in English it is also a verb.
export const monthsIn = t => [...new Set((norm(t).match(L.months) || []).map(m => monthCanon[m] || m))];

export function hasAdvice(text) {
  return L.advice.test(norm(text));
}

// article: { article_id, permalink, publication, language, text_content }
// rawClaims: what a model proposed. Each needs statement + evidence_quote.
// Returns the same claims with status "verified" or "rejected".
export function validateClaims(article, rawClaims, storyId = 'sty_local') {
  const textNorm = norm(article.text_content);
  const paragraphs = String(article.text_content || '').split(/\n\s*\n/);
  const seenStatements = new Set();
  const language = article.language || 'en';

  return rawClaims.map((c, idx) => {
    const errors = [];
    const warnings = [];
    const statement = String(c.statement || '').trim();
    const quote = String(c.evidence_quote || '').trim();
    const sN = norm(statement);
    const qN = norm(quote);
    const f = c.figure || null;

    if (!statement) errors.push('empty_statement');
    if (seenStatements.has(sN)) errors.push('duplicate_statement');
    seenStatements.add(sN);

    // The quote must be copied, not paraphrased. If it is not an exact passage
    // of the article, the claim is rejected even when it "sounds" right.
    let location = null;
    if (qN.length < 20) errors.push('quote_too_short');
    if (qN.length > 600) errors.push('quote_too_long');
    if (/\.\.\.|…/.test(quote)) errors.push('ellipsis_in_quote');
    const pos = textNorm.indexOf(qN);
    if (pos === -1) errors.push('evidence_not_found_in_article');
    else {
      const pIdx = paragraphs.findIndex(p => norm(p).includes(qN));
      location = { paragraph: pIdx >= 0 ? pIdx + 1 : null, char_start_normalized: pos, char_end_normalized: pos + qN.length };
    }

    // Every number in the sentence must sit in the quote itself.
    // A figure that appears in a different paragraph of the same article does not count.
    const sNum = extractNumbers(statement, language);
    const qNum = extractNumbers(quote, language);
    for (const n of sNum.nums) {
      if (n.isYear) continue;
      if (!numIn(n.v, qNum.nums) && !numIn(n.raw, qNum.nums)) errors.push(`statement_number_not_in_evidence:${n.tok}`);
    }
    for (const tm of sNum.times) if (!qNum.times.includes(tm)) errors.push(`statement_time_not_in_evidence:${tm}`);

    const sMonths = monthsIn(statement);
    const qMonths = monthsIn(quote);
    if (sMonths.length && qMonths.length && sMonths.some(m => !qMonths.includes(m))) errors.push(`period_month_mismatch:${sMonths.join('/')}`);
    if (sMonths.length && !qMonths.length) warnings.push('period_taken_from_context');

    if (f) {
      const vt = norm(f.value_text);
      if (!vt) errors.push('figure_value_text_missing');
      else if (!qN.includes(vt)) errors.push(`figure_value_text_not_in_quote:${f.value_text}`);
      const vtNum = extractNumbers(f.value_text, language).nums[0];
      if (!vtNum || !(close(vtNum.v, f.value) || close(vtNum.raw, f.value))) errors.push(`figure_value_mismatch:${f.value}!=${f.value_text}`);
      if (!numIn(f.value, sNum.nums) && !sNum.nums.some(n => close(n.v, vtNum ? vtNum.v : NaN))) errors.push('figure_not_stated_in_statement');

      if (f.unit === 'percent') {
        if (!L.percent.test(qN)) errors.push('unit_percent_not_in_evidence');
        if (!L.percent.test(sN) || L.pp.test(sN)) errors.push('unit_percent_not_in_statement');
      } else if (f.unit === 'percentage_points') {
        if (!L.pp.test(qN)) errors.push('unit_pp_not_in_evidence');
        if (!L.pp.test(sN)) errors.push('unit_pp_not_in_statement');
      } else if (f.unit === 'basis_points') {
        if (!L.bp.test(qN)) errors.push('unit_bp_not_in_evidence');
        if (!L.bp.test(sN)) errors.push('unit_bp_not_in_statement');
      }
      if (f.currency) {
        const cur = String(f.currency).toUpperCase();
        const re = CURRENCY[cur] || new RegExp(`\\b${cur.toLowerCase()}\\b`);
        if (!re.test(qN)) errors.push(`currency_not_in_evidence:${cur}`);
        if (!re.test(sN)) errors.push(`currency_not_in_statement:${cur}`);
      }
      const basisLex = L.basis[f.comparison_basis];
      if (basisLex) {
        if (!anyMatch(basisLex, qN)) errors.push(`basis_not_supported_by_evidence:${f.comparison_basis}`);
        if (!anyMatch(basisLex, sN)) errors.push(`basis_missing_in_statement:${f.comparison_basis}`);
        for (const other of L.conflicts[f.comparison_basis] || []) {
          if (anyMatch(L.basis[other], sN)) errors.push(`basis_conflict_in_statement:${other}`);
          if (anyMatch(L.basis[other], qN) && !anyMatch(basisLex, qN)) errors.push(`basis_conflicts_with_evidence:${other}`);
        }
      }
      if (f.direction === 'up' || f.direction === 'down') {
        const same = f.direction === 'up' ? L.up : L.down;
        const opp = f.direction === 'up' ? L.down : L.up;
        if (!same.test(sN)) errors.push(`direction_${f.direction}_missing_in_statement`);
        if (opp.test(sN)) errors.push('direction_conflict_in_statement');
        if (!same.test(qN)) errors.push(`direction_${f.direction}_not_in_evidence`);
      } else if (f.direction === 'unchanged') {
        if (!L.unchanged.test(sN) || !L.unchanged.test(qN)) errors.push('direction_unchanged_not_supported');
      }
      if (f.measure === 'estimate' || f.measure === 'forecast') {
        if (!L.estimate.test(sN)) errors.push('estimate_not_marked_in_statement');
        if (!L.estimate.test(qN)) errors.push('estimate_not_marked_in_evidence');
      } else if (L.estimate.test(sN)) {
        if (sNum.nums.filter(n => !n.isYear).length > 1) errors.push('actual_and_estimate_mixed_in_one_claim');
        else warnings.push('actual_claim_mentions_expectations');
      }
    }

    const isView = c.claim_type === 'attributed_view';
    if ((isView || c.claim_type === 'forecast_or_estimate') && !c.attribution) errors.push('attribution_missing');
    if (c.attribution) {
      const tokens = norm(c.attribution).split(/[^a-zà-ÿ0-9]+/).filter(w => w.length >= 5);
      if (tokens.length && !tokens.some(w => sN.includes(w))) errors.push('attribution_not_named_in_statement');
      if (isView && !L.speech.test(sN)) errors.push('attributed_view_without_speech_verb');
    }
    if (L.causal.test(sN) && !isView) errors.push('unattributed_causality');
    if (L.causal.test(sN) && isView && !L.causal.test(qN) && !L.speech.test(qN)) errors.push('causality_not_in_evidence');
    if (L.speculative.test(sN) && !c.attribution) warnings.push('speculative_wording_without_attribution');
    if (L.advice.test(sN)) errors.push('investment_advice_language');

    // Company posts are claims the account made. The sentence has to say so.
    if (article.source_kind === 'social') {
      const account = article.account || article.publication;
      if (!socialLineAttributes(statement, account)) errors.push('social_claim_not_attributed');
    }

    return {
      claim_id: c.claim_id || `clm_${cyrb53((article.article_id || 'article') + '|' + qN + '|' + sN)}`,
      local_id: c.local_id || `c${idx + 1}`,
      story_id: storyId,
      statement,
      claim_type: c.claim_type || 'other_fact',
      attribution: c.attribution || null,
      source_kind: article.source_kind || 'article',
      account: article.account || null,
      // The model is not allowed to invent these. The program attaches them.
      source_article_id: article.article_id || null,
      source_url: article.permalink || null,
      publication: article.publication || null,
      figure: f,
      status: errors.length ? 'rejected' : 'verified',
      errors,
      warnings,
      internal: { evidence_quote: quote, evidence_location: location },
    };
  });
}
