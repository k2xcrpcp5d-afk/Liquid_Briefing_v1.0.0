// Runs one real episode with every outside call replaced by a canned reply.
// Nothing here reaches the network or spends credit.
import { runEpisode } from '../../server/pipeline/episode.js';
import { loadTopicShelves } from '../../server/pipeline/scout.js';

const EMPTY_RSS = '<?xml version="1.0"?><rss><channel></channel></rss>';

// The AI source judge's reply (server/pipeline/judge.js). judge may be:
// - an object mapping a source to its verdict: { 'evil.example': 'block' },
// - a function from the asked sources to verdict rows,
// - 'fail', for a judge that is down.
// A source with no verdict in the object is answered "unsure".
function judgeReply(judge, sources) {
  if (judge === 'fail') return { ok: false, status: 500, json: async () => ({ error: { message: 'the judge is down' } }) };
  const rows = typeof judge === 'function'
    ? judge(sources)
    : sources.map(({ source }) => ({ source, verdict: (judge && judge[source]) || 'unsure', reason: 'A test verdict.' }));
  return { ok: true, json: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ verdicts: rows }) }] }] }) };
}

// routes maps an address, or the start of one, to an RSS string (or, for an
// article page, any text, and for the X API an object, sent back as JSON).
// writer(user, system) returns the segments. search is
// the web search's reply, judge the source judge's (see judgeReply).
// verdictsFile keeps the judge's verdicts between episodes; without it, there is no cache.
// Returns the finished job, and what the writer, the search and the judge were sent.
export async function episodeWith({ question, routes = {}, writer, search = { output: [] }, judge, verdictsFile, language = 'en', length = 'short', host = 'pip', memory = [], listener = '', name = 'Ada', localHour } = {}) {
  const previous = { fetch: global.fetch, openai: process.env.OPENAI_API_KEY, eleven: process.env.ELEVENLABS_API_KEY, verdicts: process.env.SOURCE_VERDICTS_FILE };
  process.env.OPENAI_API_KEY = 'test-openai';
  process.env.ELEVENLABS_API_KEY = 'test-eleven';
  if (verdictsFile) process.env.SOURCE_VERDICTS_FILE = verdictsFile;
  else delete process.env.SOURCE_VERDICTS_FILE;
  const seen = { writer: null, search: null, judge: [], fetched: [] };
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    seen.fetched.push(address);
    if (address.includes('elevenlabs.io')) return { ok: true, arrayBuffer: async () => new Uint8Array(32).buffer };
    if (address.includes('/v1/responses')) {
      const body = JSON.parse(options.body);
      // The web search uses a tool. The source judge does not.
      if (!body.tools) {
        seen.judge.push(body);
        return judgeReply(judge, JSON.parse(body.input).sources);
      }
      seen.search = body;
      return { ok: true, json: async () => search };
    }
    if (address.includes('api.openai.com')) {
      const body = JSON.parse(options.body);
      seen.writer = { body, system: body.messages[0].content, user: JSON.parse(body.messages[1].content) };
      const segments = writer ? writer(seen.writer.user, seen.writer.system) : [];
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ segments }) } }] }) };
    }
    const reply = routes[address] || Object.entries(routes).find(([prefix]) => address.startsWith(prefix))?.[1];
    // An object is a JSON reply (the X API). Anything else is text.
    if (reply && typeof reply === 'object') return { ok: true, json: async () => reply, text: async () => JSON.stringify(reply) };
    return { ok: true, text: async () => reply || EMPTY_RSS };
  };
  const job = { id: 'test-job' };
  try {
    await runEpisode(job, { name, language, question, length, host, memory, listener, localHour });
    return { job, seen };
  } finally {
    global.fetch = previous.fetch;
    if (previous.openai == null) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.openai;
    if (previous.eleven == null) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = previous.eleven;
    if (previous.verdicts == null) delete process.env.SOURCE_VERDICTS_FILE; else process.env.SOURCE_VERDICTS_FILE = previous.verdicts;
  }
}

// items: [title, link, description, pubDate?]
export const rssOf = items => `<?xml version="1.0"?><rss><channel>${items.map(([title, link, text, date]) => (
  `<item><title>${title}</title><link>${link}</link><description>${text}</description>${date ? `<pubDate>${date}</pubDate>` : ''}</item>`
)).join('')}</channel></rss>`;

// A Google News search feed. items: [headline, outlet name, outlet address, pubDate?, link?]
export const googleNewsOf = items => `<?xml version="1.0"?><rss><channel>${items.map(([title, outlet, home, date, link], i) => (
  `<item><title>${title} - ${outlet}</title><link>${link || `https://news.google.com/rss/articles/CBMitest${i}?oc=5`}</link>${date ? `<pubDate>${date}</pubDate>` : ''}<source url="${home}">${outlet}</source></item>`
)).join('')}</channel></rss>`;

// An old-style Google News link, which carries the article's address inside it:
// base64 of a small record whose third field is the address, length first.
export function googleNewsLink(url) {
  const address = Buffer.from(url, 'latin1');
  const length = address.length < 128 ? [address.length] : [(address.length & 0x7f) | 0x80, address.length >> 7];
  const record = Buffer.concat([Buffer.from([0x08, 0x13, 0x22, ...length]), address, Buffer.from([0xd2, 0x01, 0x00])]);
  return `https://news.google.com/rss/articles/${record.toString('base64url')}?oc=5`;
}

// The first feed of a named outlet on the space shelf.
export const spaceFeed = name => loadTopicShelves().find(shelf => shelf.id === 'space').outlets.find(outlet => outlet.name === name).feeds[0];
