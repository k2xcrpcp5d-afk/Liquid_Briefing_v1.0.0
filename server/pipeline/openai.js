// One call to OpenAI. The key is read from the environment on the server.
// It is never sent to the browser.

async function chatJson(apiKey, model, system, user, maxTokens) {
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      response_format: { type: 'json_object' },
      max_completion_tokens: maxTokens,
      // gpt-5 spends time "thinking" unless this is set. Low is enough for routing and a script.
      ...(/gpt-5/i.test(model) ? { reasoning_effort: 'low' } : {}),
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error && data.error.message ? data.error.message : `OpenAI returned ${response.status}`;
    throw new Error(message);
  }
  const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  try { return JSON.parse(text || '{}'); } catch { return {}; }
}

export async function extractClaims(apiKey, article) {
  const model = process.env.OPENAI_EXTRACT_MODEL || 'gpt-5-mini';
  const parsed = await chatJson(apiKey, model, [
    'You extract checkable news claims. Reply with JSON only: {"claims":[{"statement":"","evidence_quote":"","claim_type":"other_fact"}]}.',
    'evidence_quote must be copied exactly from the article, at least 20 characters, with no ellipsis.',
    'Every number in the statement must appear in that quote, written the same way.',
    'No investment advice. At most 4 claims. If nothing is checkable, return {"claims":[]}.',
  ].join(' '), `Publication: ${article.publication}\n\n${article.text_content}`, 1500);
  return Array.isArray(parsed.claims) ? parsed.claims.slice(0, 4) : [];
}

// Ask the model to search the open web and come back with real article links and copied sentences.
export async function searchWeb(apiKey, question, language) {
  const model = process.env.OPENAI_RESEARCH_MODEL || 'gpt-5-mini';
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      tools: [{ type: 'web_search' }],
      instructions: [
        `Find recent news that answers the listener. Today is ${new Date().toISOString().slice(0, 10)}. Search widely, not one site.`,
        'Reply with JSON only: {"articles":[{"title":"","url":"","publisher":"","quotes":["one or two exact sentences copied from the article"]}]}',
        'Collect about 8 articles from different outlets. Each quote must be verbatim from that page and must contain any number you would mention.',
        `Prefer ${language === 'de' ? 'German' : language === 'nl' ? 'Dutch' : 'English'} sources when they exist.`,
      ].join(' '),
      input: question || 'What is the most important news today?',
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error && data.error.message ? data.error.message : `OpenAI search returned ${response.status}`;
    throw new Error(message);
  }
  let text = '';
  for (const item of data.output || []) {
    if (item.type !== 'message') continue;
    for (const part of item.content || []) if (part.type === 'output_text') text += part.text || '';
  }
  let parsed;
  try { parsed = JSON.parse(text || '{}'); } catch { parsed = {}; }
  return Array.isArray(parsed.articles) ? parsed.articles : [];
}

const TOPICS = ['general', 'politics', 'business', 'tech', 'science', 'sport', 'culture', 'local'];

// The small model only chooses a shelf in the registry. It does not search.
export async function understandQuestion(apiKey, question, language) {
  const model = process.env.OPENAI_EXTRACT_MODEL || 'gpt-5-mini';
  try {
    const parsed = await chatJson(apiKey, model, [
      'Classify a news question. Reply with JSON only: {"country":"DE|NL|GB|INT","region":"Hamburg or empty","topic":"general|politics|business|tech|science|sport|culture|local"}.',
      'Use DE for Germany, NL for the Netherlands, GB for the United Kingdom, INT only when the question is clearly worldwide and names no country.',
      'Use local and region Hamburg when the question is about that city.',
      `The listener's language code is ${language}. Use it only when the question names no place.`,
    ].join(' '), question || 'the news today', 300);
    return {
      country: ['DE', 'NL', 'GB', 'INT'].includes(parsed.country) ? parsed.country : null,
      region: parsed.region === 'Hamburg' ? 'Hamburg' : null,
      topic: TOPICS.includes(parsed.topic) ? parsed.topic : null,
    };
  } catch {
    return { country: null, region: null, topic: null };
  }
}

// Used only when no curated topic shelf matches. The caller still rejects
// any domain that is not on sources/trusted-domains.json.
export async function proposeSources(apiKey, question, shelves) {
  const model = process.env.OPENAI_EXTRACT_MODEL || 'gpt-5-mini';
  const ids = (shelves || []).map(shelf => shelf.id).join(', ');
  const parsed = await chatJson(apiKey, model, [
    'Choose a topic shelf or propose outlets. Reply with JSON only: {"shelf_id":"","outlets":[{"name":"","homepage":"","feeds":["https://..."],"domains":["example.com"]}]}.',
    `shelf_id must be one of: ${ids}. Leave it empty if none fits.`,
    'If none fits, propose at most 5 outlets that a careful editor would trust for this subject. feeds must be https RSS or Atom URLs on that outlet\'s own domain.',
    'Do not invent a quote. Do not search.',
  ].join(' '), question || 'the news', 800);
  const known = new Set((shelves || []).map(shelf => shelf.id));
  return {
    shelf_id: known.has(parsed.shelf_id) ? parsed.shelf_id : null,
    outlets: Array.isArray(parsed.outlets) ? parsed.outlets.slice(0, 5) : [],
  };
}

export async function writeScript(apiKey, { language, name, minWords, maxWords, minutes, claims }) {
  const model = process.env.OPENAI_WRITER_MODEL || 'gpt-5-mini';
  const langName = { en: 'English', de: 'German', nl: 'Dutch' }[language] || 'English';
  const parsed = await chatJson(apiKey, model, [
    `You write a spoken news briefing for Pip, a warm plain-spoken host. Write in ${langName}.`,
    `The listener asked for ${minutes} minutes. The spoken script must be between ${minWords} and ${maxWords} words. Fill that length. Do not stop early.`,
    `Do not mention a length in the greeting or the closer. If you do, the only number you may say is ${minutes}. Never say 2 minutes.`,
    'Use only the claims you are given. Every story or background segment must list the claim_ids it uses.',
    'Claims with role background are context from the same sources. Start those sentences with "For context".',
    'A claim with source_kind social is the account speaking. Write "SpaceX says" or "Elon Musk posted". Never state a post as a fact.',
    'Do not add a number, date, or fact that is not in those claims. No investment advice.',
    'Greeting and closer segments have empty claim_ids and must not state news.',
    'Reply with JSON only: {"segments":[{"kind":"greeting|story|background|closer","text":"","claim_ids":["id"]}]}',
  ].join(' '), JSON.stringify({
    listener: name,
    claims: claims.map(claim => ({
      id: claim.claim_id,
      statement: claim.statement,
      source: claim.publication,
      role: claim.role || 'fresh',
      source_kind: claim.source_kind || 'article',
    })),
  }), 5000);
  return Array.isArray(parsed.segments) ? parsed.segments : null;
}
