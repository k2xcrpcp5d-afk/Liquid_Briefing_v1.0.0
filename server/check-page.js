// The team page at /check. Listeners never see a link to it.
// Paste an article and the claims a model proposed. The checker lists which
// claims survived. Nothing is stored and nothing is sent to an outside service.
import { validateClaims } from '../checker/validate.js';
import { article, goodClaim } from '../checker/fixture.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function checkClaims(articleText, claims) {
  const record = {
    article_id: 'pasted',
    permalink: null,
    publication: 'Pasted article',
    language: 'en',
    text_content: String(articleText || ''),
  };
  return validateClaims(record, claims, 'sty_pasted');
}

export function checkPage({ articleText = article.text_content, claimsText = JSON.stringify([goodClaim], null, 2), results = null, error = '' } = {}) {
  const rows = (results || []).map(c => {
    const ok = c.status === 'verified';
    return `<li class="${ok ? 'ok' : 'bad'}"><b>${esc(ok ? 'Kept' : 'Rejected')}</b> ${esc(c.statement)}<br><span>${esc(ok ? 'Quote matched the article.' : c.errors.join(', '))}</span></li>`;
  }).join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Claim checker</title>
<style>
  body{margin:0;background:#fff;color:#0B0B0F;font:18px/1.5 Nunito,system-ui,sans-serif}
  main{max-width:760px;margin:0 auto;padding:28px 18px 64px}
  h1{font-family:Fredoka,system-ui,sans-serif;font-size:32px;margin:0 0 8px}
  p{margin:0 0 16px}
  label{display:block;font-weight:800;margin:18px 0 6px}
  textarea{width:100%;min-height:140px;font:16px/1.45 ui-monospace,monospace;padding:12px;border:3px solid #0B0B0F;border-radius:12px}
  button{margin-top:16px;font:800 17px Nunito,system-ui,sans-serif;background:#9ED8FA;color:#0B0B0F;border:3px solid #0B0B0F;border-radius:14px;padding:12px 18px;cursor:pointer}
  .err{color:#B3261E;font-weight:800}
  ul{list-style:none;padding:0}
  li{border:3px solid #0B0B0F;border-radius:14px;padding:12px 14px;margin-top:10px}
  li.ok{background:#E1F3FE}
  li span{display:block;margin-top:4px;font-size:15px}
  a{color:#0E3A57}
</style>
</head>
<body>
<main>
  <p><a href="/">Back to Liquid Briefing</a></p>
  <h1>Which claims survived?</h1>
  <p>This page is for you, not for listeners. Paste an article and a list of claims. A claim is kept only when its quote is copied from the article and its numbers, direction and wording agree with that quote.</p>
  <form method="post" action="/check">
    <label for="article">Article text</label>
    <textarea id="article" name="article">${esc(articleText)}</textarea>
    <label for="claims">Claims, as JSON</label>
    <textarea id="claims" name="claims">${esc(claimsText)}</textarea>
    <button type="submit">Check claims</button>
  </form>
  ${error ? `<p class="err">${esc(error)}</p>` : ''}
  ${results ? `<h2>${results.filter(c => c.status === 'verified').length} kept, ${results.filter(c => c.status !== 'verified').length} rejected</h2><ul>${rows}</ul>` : ''}
</main>
</body>
</html>`;
}

export function readClaims(text) {
  const data = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error('Claims must be a JSON list, like [ { "statement": "...", "evidence_quote": "..." } ].');
  return data;
}
