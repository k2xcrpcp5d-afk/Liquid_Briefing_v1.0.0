# Trusted sources

This is the list of news outlets Liquid Briefing is allowed to read. It lives in `sources/registry.json`. The briefing does not search the whole web.

## Why a list, and not "search everything"

Open-web search has two problems.

It costs more. Every question asks a model to browse, and that bill grows even when the pages are useless.

It drifts. A search for Hamburg can come back with a celebrity story that shares one word. The checker then has nothing solid to quote, and the episode collapses into one short sentence. That is what the eight-second run was: three fixed feeds, no matching quote, and an honest "I could not check a source."

A list fixes both. For each country and each topic we keep at most five outlets we have already decided to trust. The question only chooses which shelf to open. The model does not get to invent a new website.

The checker is also more accurate this way. We read the feed, then the article page on that same outlet, and a sentence is spoken only when the quote is really there.

## What a row means

Each shelf has:

- `country`: `DE`, `NL`, `GB`, or `INT` for the international shelf. Britain is `GB` because that is the country code.
- `region`: only when the shelf is a city. Hamburg is the one city so far.
- `topic`: `general`, `politics`, `business`, `tech`, `science`, `sport`, `culture`, or `local`.
- up to five `outlets`. Each outlet has a name, a homepage, one or more feed addresses, a language, one line on why it is trusted, whether it is paywalled, and the domains we are allowed to open.

`feed_status: "ok"` means that on 2 December 2026 the feed answered and contained stories. Outlets with no working feed are not inside a shelf. They are in `unavailable` at the top of the file, with the reason:

- hamburg.de has no public RSS (`/rss/` was a 404).
- Reuters' public news XML was a 404. Their wire is a paid licence.
- Associated Press returned 403.
- AFP's RSS address was a 404.

Paywalled outlets (Spiegel, Zeit, Hamburger Abendblatt, NRC, Volkskrant, Trouw, Financial Times) stay in the list because their feeds still carry headlines and often a first paragraph. The full page may stop us. They are marked `"paywalled": true`.

## Shelves that are filled

Germany: general, politics, business, tech, science, sport, culture, and Hamburg local (NDR Hamburg, tagesschau Hamburg, Hamburger Abendblatt, Hamburger Morgenpost).

Netherlands: general, politics, business, tech, sport, culture. There is no separate science shelf yet, so a science question uses the general Dutch outlets.

United Kingdom: general, politics, business, tech, science, sport, culture.

International fallback, added to every question: BBC World, DW, DW World, The Guardian world desk, tagesschau's foreign desk.

## How a question picks a shelf

1. A small model reads the question and answers with a country, an optional city, and a topic. It does not search.
2. If that call fails, simple word rules do the same job. "Hamburg" selects the Hamburg shelf. "Amsterdam" selects the Netherlands. "London" selects Britain.
3. The program opens that shelf, and also the international shelf, so a thin city day can still use a world story that really matches the question.
4. It reads only those feeds. It ranks the stories by the words in the question.
5. It downloads the article page only if the site is one of the domains on that shelf. Any other address is skipped and never requested.
6. A model proposes quotes. The checker keeps a quote only when it is copied from the page we downloaded.
7. Another model writes the episode to the length you asked for. A 3 minute request is aimed at 170 to 200 seconds. A sentence that was not tied to a checked quote is dropped before the voice is called.
8. If nothing survived, Pip names the outlets that were checked and says none of them had a sentence that could be verified.

`OPEN_WEB_FALLBACK` in `.env` stays `false`. Setting it to `true` turns the old web search back on, but article pages are still limited to registry domains. Leave it false.

## How to add a country or an outlet

1. Find the outlet's RSS or Atom address. Open it in a browser. You should see a list of recent stories, not a login page and not a 404.
2. Add an outlet object to the right shelf. If the country is new, add a shelf with `"country": "XX"` and `"topic": "general"` first. Copy the shape of an existing outlet.
3. Keep the shelf at five outlets or fewer. If you add a sixth, remove the weakest one.
4. Set `domains` to the site the articles actually live on (`ndr.de`, not the feed host, if those differ). The downloader refuses every other domain.
5. Set `paywalled` to true if you cannot read the whole article without paying.
6. Run `npm test`. The registry test checks that every shelf has a country, a topic, and at most five outlets with a feed address.

Do not add a feed you have not opened yourself. A feed that returns nothing will make the episode say the source was checked when it was not really there.
