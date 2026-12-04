// Runs one real episode with every outside call replaced by a canned reply.
// Nothing here reaches the network or spends credit.
import { runEpisode } from '../../server/pipeline/episode.js';
import { loadTopicShelves } from '../../server/pipeline/scout.js';

const EMPTY_RSS = '<?xml version="1.0"?><rss><channel></channel></rss>';

// routes maps an address, or the start of one, to an RSS string.
// writer(user, system) returns the segments. search is the web search's reply.
// Returns the finished job, and what the writer and the search were sent.
export async function episodeWith({ question, routes = {}, writer, search = { output: [] }, language = 'en', length = 'short', host = 'pip', memory = [], listener = '', name = 'Ada', localHour } = {}) {
  const previous = { fetch: global.fetch, openai: process.env.OPENAI_API_KEY, eleven: process.env.ELEVENLABS_API_KEY };
  process.env.OPENAI_API_KEY = 'test-openai';
  process.env.ELEVENLABS_API_KEY = 'test-eleven';
  const seen = { writer: null, search: null, fetched: [] };
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    seen.fetched.push(address);
    if (address.includes('elevenlabs.io')) return { ok: true, arrayBuffer: async () => new Uint8Array(32).buffer };
    if (address.includes('/v1/responses')) {
      seen.search = JSON.parse(options.body);
      return { ok: true, json: async () => search };
    }
    if (address.includes('api.openai.com')) {
      const body = JSON.parse(options.body);
      seen.writer = { body, system: body.messages[0].content, user: JSON.parse(body.messages[1].content) };
      const segments = writer ? writer(seen.writer.user, seen.writer.system) : [];
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ segments }) } }] }) };
    }
    const rss = routes[address] || Object.entries(routes).find(([prefix]) => address.startsWith(prefix))?.[1];
    return { ok: true, text: async () => rss || EMPTY_RSS };
  };
  const job = { id: 'test-job' };
  try {
    await runEpisode(job, { name, language, question, length, host, memory, listener, localHour });
    return { job, seen };
  } finally {
    global.fetch = previous.fetch;
    if (previous.openai == null) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.openai;
    if (previous.eleven == null) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = previous.eleven;
  }
}

// items: [title, link, description, pubDate?]
export const rssOf = items => `<?xml version="1.0"?><rss><channel>${items.map(([title, link, text, date]) => (
  `<item><title>${title}</title><link>${link}</link><description>${text}</description>${date ? `<pubDate>${date}</pubDate>` : ''}</item>`
)).join('')}</channel></rss>`;

// The first feed of a named outlet on the space shelf.
export const spaceFeed = name => loadTopicShelves().find(shelf => shelf.id === 'space').outlets.find(outlet => outlet.name === name).feeds[0];
