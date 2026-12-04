// Shared number and text helpers.
// The checker must compare "0.4%" with "0.4 percent" without letting a model
// decide whether two figures are "close enough". These functions only normalise
// spelling. They never decide that a claim is true.

// Make two pieces of text comparable: lower case, straight quotes, one kind of dash.
export function norm(s) {
  return String(s || '')
    .normalize('NFKC')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// Scale words. "Billion" is 10^9 in English but 10^12 in German, where 10^9
// is "Milliarde". Dutch says miljard for 10^9 and biljoen for 10^12.
const SCALE = { trillion: 1e12, tn: 1e12, billion: 1e9, bn: 1e9, milliarden: 1e9, miljard: 1e9, million: 1e6, millionen: 1e6, miljoen: 1e6, mn: 1e6, m: 1e6, thousand: 1e3, k: 1e3 };
const SCALE_BY_LANGUAGE = {
  de: { ...SCALE, billion: 1e12, billionen: 1e12, milliarde: 1e9, mrd: 1e9, mio: 1e6, tausend: 1e3 },
  nl: { ...SCALE, biljoen: 1e12, miljarden: 1e9, mld: 1e9, miljoenen: 1e6, mln: 1e6, duizend: 1e3 },
};
// Longest word first, so "millionen" is read as one word and not as "million" plus "en".
const scalePattern = table => new RegExp(`^\\s?(${Object.keys(table).sort((a, b) => b.length - a.length).join('|')})\\b`);
const SCALE_PATTERN = { en: scalePattern(SCALE), de: scalePattern(SCALE_BY_LANGUAGE.de), nl: scalePattern(SCALE_BY_LANGUAGE.nl) };

// Pull numbers out of a sentence.
// "59 million" becomes both the raw 59 and the scaled 59,000,000, so a claim
// cannot sneak a scale word past the check. Years (1900-2100) are marked so a
// date is not treated as a statistic. In German and Dutch "2,7" is 2.7.
// A token that cannot be read in this language ("2,7" in English) is listed in
// unparsed, so a caller can refuse it instead of skipping it.
export function extractNumbers(text, lang) {
  const t = norm(text);
  const times = [];
  const rest = t.replace(/\b(\d{1,2}):(\d{2})\b/g, m => { times.push(m); return ' '; });
  const decimalComma = ['de', 'nl', 'fr', 'es', 'it'].includes(lang);
  const scale = SCALE_BY_LANGUAGE[lang] || SCALE;
  const scaleRe = SCALE_PATTERN[lang] || SCALE_PATTERN.en;
  const nums = [];
  const unparsed = [];
  const re = /-?\d+(?:[.,]\d+)*/g;
  let m;
  while ((m = re.exec(rest)) !== null) {
    const tok = m[0];
    const raw = decimalComma ? Number(tok.replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')) : Number(tok.replace(/,(?=\d{3}\b)/g, ''));
    if (!Number.isFinite(raw)) {
      unparsed.push(tok);
      continue;
    }
    const sc = rest.slice(m.index + tok.length).match(scaleRe);
    const v = sc ? raw * scale[sc[1]] : raw;
    nums.push({ tok: sc ? tok + ' ' + sc[1] : tok, v, raw, isYear: !sc && Number.isInteger(raw) && raw >= 1900 && raw <= 2100 && !/[.,]/.test(tok) });
  }
  return { nums, times, unparsed };
}

// Equal for practical purposes, including 0.1 and 0.10.
export const close = (a, b) => Math.abs(Math.abs(a) - Math.abs(b)) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
export const numIn = (x, list) => list.some(n => close(n.v, x) || close(n.raw, x));

// Does the text name this word? A long lowercase word may sit inside a longer
// one (rocket in rockets, klima in klimawandel). A short one must be a word of
// its own, so "ai" is not found in "said" and "eu" is not found in "Europe".
// A word with capitals (US, IT, WHO) must be written that way.
export function mentions(text, anchor) {
  const word = String(anchor || '');
  if (!word) return false;
  const exactCase = word !== word.toLowerCase();
  const haystack = exactCase ? String(text || '') : String(text || '').toLowerCase();
  if (!exactCase && word.length > 4) return haystack.includes(word);
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'u').test(haystack);
}
