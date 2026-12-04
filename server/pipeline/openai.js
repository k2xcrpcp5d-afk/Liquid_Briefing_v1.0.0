// One call to OpenAI. The key is read from the environment on the server.
// It is never sent to the browser.

import { articlesFromSearchText } from './briefing.js';
import { blockedBy, domainAllowed, webAddress } from '../../checker/trust.js';

// gpt-5 and the o-series take a reasoning effort. Older models reject the field.
const REASONING_MODEL = /^(gpt-5|o\d)/i;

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

const SEARCH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['articles'],
  properties: {
    articles: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'url', 'publisher', 'language', 'quotes'],
        properties: {
          title: { type: 'string' },
          url: { type: 'string' },
          publisher: { type: 'string' },
          // The page's language, so the gate reads "2,7" as 2.7 in a German quote.
          language: { type: 'string', description: 'Two-letter code of the page language, such as en, de or nl.' },
          quotes: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};

// Host and path of a page, so "https://www.bbc.co.uk/news/a/?utm_source=openai"
// and "https://bbc.co.uk/news/a" count as the same page.
function pageKey(url) {
  const parsed = webAddress(url);
  if (!parsed) return '';
  return parsed.hostname.toLowerCase().replace(/^www\./, '') + parsed.pathname.replace(/\/+$/, '');
}

// The pages the search really used: the sources it reports, the pages it
// opened, and the pages its answer cites.
function returnedSources(data) {
  const urls = [];
  for (const item of data.output || []) {
    if (item.type === 'web_search_call' && item.action) {
      for (const source of item.action.sources || []) if (source && source.url) urls.push(source.url);
      if (item.action.url) urls.push(item.action.url);
    }
    if (item.type === 'message') {
      for (const part of item.content || []) {
        for (const note of part.annotations || []) if (note && note.type === 'url_citation' && note.url) urls.push(note.url);
      }
    }
  }
  return new Set(urls.map(pageKey).filter(Boolean));
}

// Ask the model to search the web and come back with article links and copied
// sentences. Since rework R2 the search is not limited to a list of domains:
// what it finds goes through the same door as every other finding, with the
// blocklist and the AI source judge. The model types its own JSON, so an
// address in it is kept only when it is an http(s) page that is not blocked,
// and that the search really returned. When the reply reports no pages, there
// is no way to tell a real page from a made-up one, so only pages on the
// vetted list (listed) are kept, as before.
export async function searchWeb(apiKey, question, language, { blocked = [], listed = [] } = {}) {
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
      include: ['web_search_call.action.sources'],
      ...(REASONING_MODEL.test(model) ? { reasoning: { effort: 'low' } } : {}),
      text: { format: { type: 'json_schema', name: 'findings', strict: true, schema: SEARCH_SCHEMA } },
      instructions: [
        `Find recent news that answers the listener. Today is ${new Date().toISOString().slice(0, 10)}. One search is enough.`,
        'Prefer established news outlets, news agencies and official sources. Give each article\'s own address as its url, and its outlet\'s name as publisher.',
        'Collect about 4 articles. Each quote must be one or two sentences copied verbatim from that page, and must contain any number you would mention.',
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
  const sources = returnedSources(data);
  const articles = articlesFromSearchText(text);
  const kept = articles.filter(article => {
    const url = article && article.url;
    if (!webAddress(url) || blockedBy(url, blocked)) return false;
    return sources.size ? sources.has(pageKey(url)) : domainAllowed(url, listed);
  });
  if (kept.length < articles.length) console.log(`[briefing] web search kept ${kept.length} of ${articles.length} articles: the rest were blocked, not http(s) pages, or not pages the search returned`);
  return kept;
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

// "Good morning" only when it is morning for the listener. The page sends
// their local hour. Without it, no time-of-day greeting at all.
export function timeOfDayNote(hour) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return 'You do not know the time of day where they are, so do not say good morning, good evening or the like.';
  if (hour >= 5 && hour < 12) return 'It is morning where they are.';
  if (hour >= 12 && hour < 18) return 'It is afternoon where they are, so do not say good morning.';
  if (hour >= 18 && hour < 23) return 'It is evening where they are, so do not say good morning.';
  return 'It is night where they are, so do not say good morning.';
}

// listed, judged or unverified. A finding the door never marked counts as unverified.
export function outletCheck(claim) {
  if (!claim || claim.unverified_outlet) return 'unverified';
  return claim.outlet_check === 'listed' || claim.outlet_check === 'judged' ? claim.outlet_check : 'unverified';
}

// A day as YYYY-MM-DD, or null. The gate reads the same day back from the finding.
function dayOf(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : null;
}

// claims arrive newest first, each with a story_key (briefingMaterial()).
// memory decides the hello: welcome back or not. industry is true only for the
// hosts the industry angle fits. localHour is the listener's hour, when known.
export async function writeScript(apiKey, { language, name, minWords, maxWords, minutes, claims, host, listener, memory, question, localHour, industry = false }) {
  const model = process.env.OPENAI_WRITER_MODEL || 'gpt-5-mini';
  const langName = { en: 'English', de: 'German', nl: 'Dutch' }[language] || 'English';
  const today = new Date().toISOString().slice(0, 10);
  const system = [
    `You write a spoken news briefing the host says out loud to one person. Write in ${langName}. This is your own wording, not a stack of article quotes.`,
    `Host: ${host}. You are talking to ${name}. ${listener || 'No extra profile.'}`,
    memory || `${name} has no earlier briefing. Say hello, do not say welcome back, and introduce the topic.`,
    timeOfDayNote(localHour),
    'Open with a short hello by name, as the note above says. Then lead with the most important, newest story in the findings, and let it answer the question. Then tell the stories connected to it. Findings with the same story_key are one story: tell them together, and say how each story links to the lead. If the findings say what comes next, say it in a finding line. Do not guess. Then a short goodbye.',
    industry ? 'Say what it means for competitors or the industry, only when the findings show they are affected.' : '',
    `Today is ${today}. Findings are newest first, and published is the day the outlet published one, so you may say "yesterday" or "on Tuesday" from it. A finding with background true is older: use it as context, not as news. A finding with headline_only true is only a headline: say no more than it says.`,
    'A finding may have article: key paragraphs of the article itself. They belong to that finding, so a line that uses them cites that finding\'s id.',
    'A finding with source_kind social is a post on X. It is the account\'s own claim, not a checked fact: say who posted it, with a word like says, said or posted ("SpaceX says ...").',
    'Do not paste a finding. A finding line is still your sentence, with kind "finding" and the claim_ids it uses. Everything else is kind "greeting", "transition", "explanation" or "closer", with empty claim_ids.',
    // The gate (checker/briefing-gate.js) drops host talk that reports news, and caps it at 40% of the words.
    'A line with empty claim_ids carries no news: no numbers, dates, quotations, or anyone doing something. Use those lines for the hello, a short explanation of a term, the link between two stories, and the goodbye. Keep them to about a third of the words.',
    'Every number and every direct quotation must come from the findings the line cites. Do not invent a recent event that is not in them.',
    // The gate drops a line that cites an unverified outlet without naming it.
    'Each finding has an outlet field. listed: the outlet is on our vetted list. judged: it is not, but a source check found no problem. unverified: nobody vetted it. Prefer listed findings. A line that uses an unverified finding must say whose report it is, with the outlet name from its source field ("according to ...").',
    'Stay on the asked topic. No unrelated subject. No investment advice.',
    `The listener asked for ${minutes} minutes, so aim for ${minWords} to ${maxWords} words. If the findings do not carry that much, write less: do not stretch. Do not mention a length. If you do, the only number of minutes you may say is ${minutes}.`,
    'Reply with JSON only: {"segments":[{"kind":"greeting|finding|transition|explanation|closer","text":"","claim_ids":["id"]}]}',
  ].filter(Boolean).join(' ');
  const user = JSON.stringify({
    listener: name,
    question,
    question_minutes: minutes,
    today,
    claims: claims.map(claim => ({
      id: claim.claim_id,
      statement: claim.internal ? claim.internal.evidence_quote : claim.statement,
      source: claim.publication,
      // How far the outlet was vetted (checker/trust.js): listed, judged or unverified.
      outlet: outletCheck(claim),
      source_kind: claim.source_kind || 'article',
      published: dayOf(claim.published),
      story_key: claim.story_key || null,
      headline_only: Boolean(claim.headline_only),
      background: Boolean(claim.background),
      // The key paragraphs of the article, when its page was read (article.js).
      article: claim.article_text || undefined,
    })),
  });
  // A 10-minute script with 24 findings needs room. At 5,000 tokens it could
  // be cut off, and a cut-off reply is broken JSON.
  const maxTokens = Math.max(5000, 3000 + maxWords * 4);
  const parsed = await chatJson(apiKey, model, system, user, maxTokens);
  return Array.isArray(parsed.segments) ? parsed.segments : null;
}
