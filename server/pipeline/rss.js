// Read a handful of public news feeds. The text we keep is the feed's own
// summary, so the checker can look for a quote without scraping the full site.

export const FEEDS = [
  { url: 'https://www.ndr.de/nachrichten/hamburg/index-rss.xml', publication: 'NDR Hamburg' },
  { url: 'https://www.tagesschau.de/xml/rss2/', publication: 'tagesschau' },
  { url: 'https://feeds.bbci.co.uk/news/rss.xml', publication: 'BBC' },
];

const SKIP = new Set('the and for with from that this what news there about today heute eine einer einem der die das und ist sind sind was gibt gibt es over into your you'.split(' '));

function decode(raw) {
  const inner = String(raw || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return inner
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function field(block, name) {
  const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return match ? decode(match[1]) : '';
}

export function parseFeed(xml, publication) {
  const items = [];
  const re = /<item[\s>][\s\S]*?<\/item>/gi;
  let match;
  while ((match = re.exec(xml))) {
    const block = match[0];
    const title = field(block, 'title');
    const link = field(block, 'link');
    const summary = field(block, 'content:encoded') || field(block, 'description');
    if (!title || !link || summary.length < 40) continue;
    items.push({
      title,
      permalink: link,
      publication,
      text_content: `${title}. ${summary}`.slice(0, 4000),
      language: publication === 'BBC' ? 'en' : 'de',
    });
  }
  return items;
}

function words(text) {
  return String(text || '').toLowerCase().split(/[^a-z0-9äöüß]+/).filter(word => word.length > 3 && !SKIP.has(word));
}

export function pickArticles(items, question, limit = 4) {
  const wanted = new Set(words(question));
  const ranked = items.map(item => {
    const have = words(`${item.title} ${item.text_content}`);
    let score = 0;
    for (const word of have) if (wanted.has(word)) score += 1;
    return { item, score };
  });
  ranked.sort((a, b) => b.score - a.score);
  const chosen = wanted.size ? ranked.filter(row => row.score > 0) : ranked;
  return chosen.slice(0, limit).map(row => row.item);
}

export async function loadFeeds(fetchImpl = fetch) {
  const batches = await Promise.all(FEEDS.map(async feed => {
    try {
      const response = await fetchImpl(feed.url, { headers: { 'User-Agent': 'LiquidBriefing/0.1' } });
      if (!response.ok) return [];
      return parseFeed(await response.text(), feed.publication);
    } catch {
      return [];
    }
  }));
  const seen = new Set();
  const all = [];
  for (const item of batches.flat()) {
    if (seen.has(item.permalink)) continue;
    seen.add(item.permalink);
    all.push(item);
  }
  return all;
}
