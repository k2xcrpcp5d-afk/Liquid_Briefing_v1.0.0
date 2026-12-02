// Turns checked claims into a script that tries to fill the requested length.
// Fresh lines are the ones that answer the question. The rest are background:
// the same sources, still quoted, and spoken as "For context...".
// Nothing here adds a fact that was not already verified.

export const WORDS_PER_SECOND = 2.5;

export function wordCount(text) {
  return String(text || '').split(/\s+/).filter(Boolean).length;
}

export function secondsOf(text) {
  return wordCount(text) / WORDS_PER_SECOND;
}

export function scriptText(lines) {
  return lines.map(line => line.text).join(' ');
}

function words(text) {
  return String(text || '').toLowerCase().split(/[^a-z0-9äöüß]+/).filter(word => word.length > 3);
}

function overlap(claim, question) {
  const wanted = new Set(words(question));
  let score = 0;
  for (const word of words(claim.statement)) if (wanted.has(word)) score += 1;
  return score;
}

// The first few matching claims are the news. Later ones fill time as background.
export function assignRoles(claims, question) {
  const ranked = [...claims].sort((a, b) => overlap(b, question) - overlap(a, question));
  return ranked.map((claim, index) => ({
    ...claim,
    role: index < 3 && overlap(claim, question) > 0 ? 'fresh' : 'background',
  }));
}

export function linesFromClaims(claims, name) {
  const lines = [
    { kind: 'greeting', text: `Hello ${name}. Here is what I could check.`, claim_ids: [], sources: [] },
  ];
  for (const claim of claims) {
    const background = claim.role === 'background';
    lines.push({
      kind: background ? 'background' : 'story',
      text: background ? `For context, ${claim.statement}` : claim.statement,
      claim_ids: [claim.claim_id],
      sources: [{ url: claim.source_url, publication: claim.publication }],
    });
  }
  lines.push({
    kind: 'closer',
    text: 'That is the briefing. Each fact links to its article.',
    claim_ids: [],
    sources: [],
  });
  return lines;
}

export function trimToMax(lines, maxSeconds) {
  const copy = lines.slice();
  const factual = () => copy.filter(line => line.kind === 'story' || line.kind === 'background');
  while (secondsOf(scriptText(copy)) > maxSeconds && factual().length > 1) {
    const index = copy.findLastIndex(line => line.kind === 'story' || line.kind === 'background');
    if (index < 0) break;
    copy.splice(index, 1);
  }
  return copy;
}

export function coverageNote(estimated, band, count, names) {
  const noun = count === 1 ? 'fact' : 'facts';
  const who = names || 'the trusted list';
  return `About ${estimated} seconds. I could verify ${count} ${noun} from ${who}. That is not enough to fill ${band.min} seconds, and the rest was not invented.`;
}
