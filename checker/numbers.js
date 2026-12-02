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

// Pull numbers out of a sentence.
// "59 million" becomes both the raw 59 and the scaled 59,000,000, so a claim
// cannot sneak a scale word past the check. Years (1900-2100) are marked so a
// date is not treated as a statistic.
export function extractNumbers(text, lang) {
  const t = norm(text);
  const times = [];
  const rest = t.replace(/\b(\d{1,2}):(\d{2})\b/g, m => { times.push(m); return ' '; });
  const decimalComma = ['de', 'nl', 'fr', 'es', 'it'].includes(lang);
  const SCALE = { trillion: 1e12, tn: 1e12, billion: 1e9, bn: 1e9, milliarden: 1e9, miljard: 1e9, million: 1e6, millionen: 1e6, miljoen: 1e6, mn: 1e6, m: 1e6, thousand: 1e3, k: 1e3 };
  const nums = [];
  const re = /-?\d+(?:[.,]\d+)*/g;
  let m;
  while ((m = re.exec(rest)) !== null) {
    const tok = m[0];
    const raw = decimalComma ? Number(tok.replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')) : Number(tok.replace(/,(?=\d{3}\b)/g, ''));
    if (!Number.isFinite(raw)) continue;
    const sc = rest.slice(m.index + tok.length).match(/^\s?(trillion|tn|billion|bn|milliarden|miljard|million|millionen|miljoen|mn|m|thousand|k)\b/);
    const v = sc ? raw * SCALE[sc[1]] : raw;
    nums.push({ tok: sc ? tok + ' ' + sc[1] : tok, v, raw, isYear: !sc && Number.isInteger(raw) && raw >= 1900 && raw <= 2100 && !/[.,]/.test(tok) });
  }
  return { nums, times };
}

// Equal for practical purposes, including 0.1 and 0.10.
export const close = (a, b) => Math.abs(Math.abs(a) - Math.abs(b)) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
export const numIn = (x, list) => list.some(n => close(n.v, x) || close(n.raw, x));
