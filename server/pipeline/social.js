// Official accounts, such as @SpaceX, can be quoted later.
// This stays off unless SOCIAL_SOURCES=true and X_BEARER_TOKEN is set,
// because the X API is paid. A post is never treated as a checked fact.
// The sentence has to say whose claim it is: "SpaceX says..." or "Elon Musk posted...".

export const OFFICIAL_ACCOUNTS = [
  { handle: 'SpaceX', name: 'SpaceX', topics: ['space'] },
  { handle: 'elonmusk', name: 'Elon Musk', topics: ['space', 'ai'] },
];

export function socialEnabled(env = process.env) {
  return env.SOCIAL_SOURCES === 'true' && Boolean(env.X_BEARER_TOKEN);
}

export function accountsFor(question) {
  const q = String(question || '').toLowerCase();
  return OFFICIAL_ACCOUNTS.filter(account => {
    if (account.handle === 'SpaceX' && /\bspacex\b|\bstarship\b|\bfalcon\b/.test(q)) return true;
    if (account.handle === 'elonmusk' && /\belon\b|\bmusk\b/.test(q)) return true;
    return account.topics.some(topic => topic === 'space'
      ? /\b(spacex|starship|falcon|nasa|rocket)\b/.test(q)
      : new RegExp(`\\b${topic}\\b`).test(q));
  });
}

// Both the name and a speaking verb are required. "The rocket landed" fails.
export function socialLineAttributes(text, account) {
  const n = String(text || '').toLowerCase();
  const tokens = String(account || '').toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length >= 3);
  if (!tokens.length || !tokens.every(word => n.includes(word))) return false;
  return /\b(says|said|posted|wrote|tweeted|announced|claimed)\b/.test(n);
}

export async function fetchOfficialPosts(question, fetchImpl = fetch) {
  if (!socialEnabled()) return [];
  const posts = [];
  for (const account of accountsFor(question)) {
    const url = `https://api.x.com/2/tweets/search/recent?query=${encodeURIComponent('from:' + account.handle)}&max_results=5&tweet.fields=created_at`;
    try {
      const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${process.env.X_BEARER_TOKEN}` } });
      if (!response.ok) continue;
      const data = await response.json();
      for (const tweet of data.data || []) {
        const text = String(tweet.text || '').trim();
        if (text.length < 40) continue;
        posts.push({
          title: `${account.name} posted`,
          permalink: `https://x.com/${account.handle}/status/${tweet.id}`,
          publication: account.name,
          account: account.name,
          source_kind: 'social',
          text_content: text,
          language: 'en',
        });
      }
    } catch {
      // One account failing does not stop the others. The episode still has the feeds.
    }
  }
  return posts;
}
