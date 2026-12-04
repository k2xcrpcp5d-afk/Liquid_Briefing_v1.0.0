# How a briefing answers

You name a topic. The briefing looks up what happened, on the open web and, when the topic has one, on a shelf such as space. The host then answers in your language, in that host's voice, using what your profile already says about you.

What just happened, and every number, has to come from those findings. The explanation around them, what it means and who is affected, is the host's own words. Another subject is not used to fill the time. If you do not name a topic, the briefing asks which one.

The shelves below are still the curated outlets for a named subject. They are not a pile of country headlines to pad a SpaceX question.

# The outlet list

`sources/outlets.json` is the big vetted list: several hundred news outlets, news agencies, trade papers, official bodies, journals and company newsrooms. A finding from one of its domains passes the door (`checker/trust.js`) as listed. The older lists below are merged into it, so nothing vetted before is lost. A finding from a site that is not on the list is not dropped at once: see "Outlets that are not on the list" below.

**Claude Code generated this list from its own knowledge, without opening any website. People should review it.** A domain can be wrong, can have moved, or can have been sold to someone else. An X handle can be wrong. Until a person has checked an entry, treat it as a good first guess, not as a fact.

Each outlet has an `id`, a `name`, its `domains`, a `country` and `languages`, the `beats` it covers (the top of the file lists them), a `type` (news, wire, trade, official, science or company), and optionally `region`, `feeds`, `x_handles` and `exclude`.

`exclude` lists the parts of the outlet's site that its newsroom does not write: a forum, reader blogs, paid press releases. An entry is either a host (`forums.macrumors.com`, which covers everything under it) or a host and a folder ending in `/` (`heise.de/forum/`). The door treats a page there as not on the list. So an exclusion can only make the door stricter, never let a site in. A Google News item first gives only the outlet's home address. The episode resolves its link to the real page where that is cheap, and checks that page again, so a folder entry works there too. Where the link cannot be resolved, only a host entry can be checked.

To add, fix or check an outlet:

1. Open the outlet's site. Check that the domain is really theirs, and that it is a newsroom or an official body, not a site where anyone can post.
2. List the domain without `www.`. Every subdomain and page is trusted too, so for a big company list its newsroom host (`news.microsoft.com`), never the whole company domain. If the site has a forum, reader blogs or a press-release section, add those to `exclude`.
3. Add a feed only after you opened it and saw recent stories. Feeds must be `https` and on the outlet's own domains.
4. Add an X handle only when the outlet's own site links to that account. A post from a listed handle counts as listed, so a wrong handle would let a stranger's posts in.
5. When you have checked entries, add your name and the date to `reviewed_by` at the top of the file.
6. Run `npm test`. `test/outlets.test.js` checks the shape of every entry, that no domain is listed twice, that every domain from the older lists is still there, that no platform where anyone can publish (YouTube, Medium, X, google.com…) is listed, and that no exclusion removes a whole listed domain or a checked feed.

`docs/reviews/REWORK_WIDE_COVERAGE.md` explains why the list is this wide.

## Outlets that are not on the list

A finding from a site that is not on the list goes through three steps:

- `sources/blocklist.json` lists the sites that are always dropped: satire, sites known for made-up stories, Russian state media under EU sanctions, and anonymous forums. Keep it short and certain, and give every entry a reason. A test checks that it blocks nothing on the vetted list.
- Every other unlisted site goes to the AI source judge (`server/pipeline/judge.js`): one small model call per episode, for all of them together. It answers ok, block or unsure. Its verdicts are kept for 30 days in `.cache/source-verdicts.json`, each with a reason. To have a source judged again, delete its entry, or the file.
- A finding the judge did not vouch for is kept, but marked unverified. A spoken line that uses it must name the outlet, and the page marks it "outlet not vetted".

`UNLISTED_SOURCES=drop` in `.env` turns all of this off: listed outlets only, and no judge.

When an unlisted outlet keeps coming up and is good, check it and add it to `outlets.json`. When the judge lets junk through, add it to the blocklist.

# Trusted sources

> Parts of this section describe the older shelf design, and are out of date (`docs/reviews/SOURCES_AND_SCRIPT_REVIEW.md`, section 1.3). In particular: since rework R2 and R3, an episode also uses outlets that are not on any list, and it reads the article pages of its top findings on any site that passed the door, never a private or local address. `OPEN_WEB_FALLBACK` does nothing; no code reads it.

This is the list of news outlets for those shelves. It lives in `sources/registry.json`.

## Why a list, and not "search everything"

Open-web search has two problems.

It costs more. Every question asks a model to browse, and that bill grows even when the pages are useless.

It drifts. A search for Hamburg can come back with a celebrity story that shares one word. The checker then has nothing solid to quote, and the episode collapses into one short sentence. That is what the eight-second run was: three fixed feeds, no matching quote, and an honest "I could not check a source."

A list fixes both. For each country and each topic we keep at most five outlets we have already decided to trust. The question only chooses which shelf to open. The model does not get to invent a new website. If the country shelf is too thin for a niche subject, a scout may open a topic shelf, or propose an outlet that is already on the trust list. It still cannot add a random site.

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

## The source scout

A question about SpaceX does not match "news in Britain". The country shelf can come back almost empty, and the episode would be one short sentence again. After that first read, if the checked facts are too short for the length you asked for, the scout runs.

It decides in this order:

1. It looks at the curated topic shelves in `sources/topics/`. Each file is one subject, with the same five-outlet limit. A question that says SpaceX, Starship, or NASA opens `space.json`. Bitcoin opens `crypto.json`. Climate opens `climate.json`. AI opens `ai.json`.
2. If two shelves score the same, or no shelf matches, a small model (`gpt-5-mini`) may pick one of those shelf names.
3. Only when no curated shelf fits may the model propose up to five outlets. A proposal is kept only when its domain is in `sources/trusted-domains.json` and the feed returns stories. Anything else is rejected and never downloaded. The episode log lists what was accepted and what was rejected.

The download list for that episode is the country shelf plus the outlets the scout accepted. The trust file is not itself a list of sites to fetch.

Topic shelves checked on 2 December 2026:

- Space: SpaceNews, Ars Technica Space, NASA, Spaceflight Now, BBC Science. All returned stories. SpaceX.com has no feed and the updates page is an empty script, so it is not read. NASASpaceflight's feed returned 403. Reuters still has no free feed.
- AI: MIT Technology Review (often paywalled), Ars Technica, The Verge, BBC Technology, heise.
- Crypto: CoinDesk (metered), Cointelegraph, Decrypt, The Block (some pieces paywalled).
- Climate: Carbon Brief, The Guardian environment desk, BBC Science, Climate Home News. The NASA climate feed did not return stories.

## Background, so the episode is not cut short

Fresh facts answer the question. If they are not enough to fill 170 to 200 seconds, Pip adds background from the same outlets: earlier milestones and explanations that were also quote-checked. Those lines start with "For context". They are not new guesses.

If even that cannot be checked, the episode stays shorter and says how many facts were verified and which outlets were read. It does not invent the rest. Hello and goodbye are Pip's own words and do not carry news, so they have no source. Every story line and every background line does.

## Company posts are claims, not facts

`server/pipeline/social.js` can read posts on X from official accounts. These are the `x_handles` in `sources/outlets.json` of the official bodies, companies and science outlets that a question names, plus @SpaceX and @elonmusk for space questions. At most four accounts are read, in one request per briefing, which is cancelled after 3 seconds. A post from a listed handle counts as listed. A post from any other account goes to the source judge.

It is off. `SOCIAL_SOURCES` stays `false` unless you also set `X_BEARER_TOKEN`, because the X API is paid. One request can use about 13 cents of a Basic plan; check X's current prices.

When it is on, a post may be quoted only as that account speaking: "SpaceX says..." or "Elon Musk posted...". The checker drops "The rocket landed" when the only source is the post. The company said it. We did not check it. The writer gets at most two posts, on top of the articles.

## How to add a country or an outlet

1. Find the outlet's RSS or Atom address. Open it in a browser. You should see a list of recent stories, not a login page and not a 404.
2. Add an outlet object to the right shelf. If the country is new, add a shelf with `"country": "XX"` and `"topic": "general"` first. Copy the shape of an existing outlet.
3. Keep the shelf at five outlets or fewer. If you add a sixth, remove the weakest one.
4. Set `domains` to the site the articles actually live on (`ndr.de`, not the feed host, if those differ). The downloader refuses every other domain.
5. Set `paywalled` to true if you cannot read the whole article without paying.
6. Run `npm test`. The registry test checks that every shelf has a country, a topic, and at most five outlets with a feed address.

Do not add a feed you have not opened yourself. A feed that returns nothing will make the episode say the source was checked when it was not really there.

## How to add a topic shelf

1. Copy `sources/topics/space.json` to a new file, for example `sources/topics/energy.json`.
2. Change `id` and `keywords`. Keywords are whole words. "spacex" matches a SpaceX question. A vague word like "news" would steal unrelated questions.
3. Add at most five outlets, in the same shape as the country list. Open each feed in a browser first. If it is a 404 or a login wall, put the outlet in `unavailable` with the reason, and do not give it a feed.
4. Add any new article domain to `sources/trusted-domains.json`. That file is the only way a model proposal can be accepted later. A curated shelf does not need the model, but the domain should still be listed so a proposal of the same site is allowed.
5. Run `npm test`. The tests check that a SpaceX question opens the space shelf, that the shelf reader (`fetchIfAllowed()`) never fetches a page outside its list, and that a made-up sentence is dropped.
