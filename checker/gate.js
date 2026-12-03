// The last door before a sentence can be spoken.
// Week 2 only needs the hole the web engine left open: a "reaction" line
// could state news without citing a checked claim, as long as it had no digit.
// This function closes that. The full script builder arrives with the real
// episode pipeline in week 3.

import { extractNumbers } from './numbers.js';
import { hasAdvice } from './validate.js';
import { socialLineAttributes } from '../server/pipeline/social.js';

// Lines that are allowed to be the host's own words, with no source,
// only when they do not actually report news.
const HOST_KINDS = new Set(['greeting', 'hook', 'explainer', 'transition', 'reaction', 'closer', 'signoff']);

// A short cheer is fine. A report of what happened is not, unless a claim is cited.
function statesNews(text) {
  return /\b(today|yesterday|tomorrow|closed|opened|rose|fell|announced|percent|million|billion|killed|elected|strike|storm)\b/i.test(text);
}

// segment: { kind, text, claim_ids }
// claimsById: map of claim_id -> claim (only verified claims should be passed in)
export function reviewSegment(segment, claimsById = {}) {
  const text = String(segment.text || '').trim();
  const ids = [...new Set((segment.claim_ids || []).filter(id => claimsById[id] && claimsById[id].status !== 'rejected'))];
  const reasons = [];
  if (!text) return { ok: true, reasons, claim_ids: ids };

  if (hasAdvice(text)) reasons.push('sounds like investment advice');

  const nums = extractNumbers(text, 'en').nums.filter(n => !n.isYear);
  const kind = segment.kind || 'story';
  const sourced = ids.length > 0;

  if (!sourced && nums.length) reasons.push('number without a verified source');
  if (!sourced && statesNews(text)) reasons.push('states news without a verified source');
  if (!sourced && !HOST_KINDS.has(kind)) reasons.push('states news without a verified source');

  if (sourced) {
    // A post is the account speaking, not a fact we checked ourselves.
    // "The rocket landed" is dropped. "SpaceX says the rocket landed" can stay.
    for (const id of ids) {
      const claim = claimsById[id];
      if (claim.source_kind !== 'social') continue;
      const account = claim.account || claim.publication;
      if (!socialLineAttributes(text, account)) reasons.push('social post stated as fact');
    }
    const pool = ids.flatMap(id => {
      const c = claimsById[id];
      const blob = `${c.statement || ''} ${c.internal ? c.internal.evidence_quote : ''} ${c.evidence_quote || ''}`;
      return extractNumbers(blob, 'en').nums;
    });
    const missing = nums.filter(n => !pool.some(p => p.v === n.v || p.raw === n.raw || p.tok === n.tok));
    if (missing.length) reasons.push('number not in its sources: ' + missing.map(n => n.tok).join(', '));
  }

  return { ok: reasons.length === 0, reasons: [...new Set(reasons)], claim_ids: ids };
}
