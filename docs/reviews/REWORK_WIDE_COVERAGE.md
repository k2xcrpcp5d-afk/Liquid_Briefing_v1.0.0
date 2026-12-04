# Rework: wide coverage

Branch: `claude/trusted-sources-and-script`. This rework changes part of [FIXES_A1_B3_B1.md](FIXES_A1_B3_B1.md), which came from [SOURCES_AND_SCRIPT_REVIEW.md](SOURCES_AND_SCRIPT_REVIEW.md).

This note is for someone learning to code. It explains why the trust rules are being reworked, what part R1 changed, what it costs, and what could go wrong. Parts R2 to R4 are planned but not built yet.

No paid service was called while building R1, and no website was opened. Every test fakes the network.

## Why

After fix A1, a finding could reach the writer only if it came from one of 49 domains: the outlets on the country and topic shelves, plus a short trust list. That kept junk out, but it also kept out almost everything else. A story in The New York Times or from a Dutch regional broadcaster was turned away because neither was on the list. On a niche topic, the briefing had little to say.

Ole, who owns the product, decided against that narrowing. He wants wide coverage and more knowledge on every topic. Trust should mean two things:

1. Keep out obvious junk.
2. Label what we could not vet, instead of dropping it.

Two things stay exactly as they are:

- **B3, the gate.** Every spoken line that reports news must cite a finding. Every number in it must be in the finding it cites, read in the right language and at the right scale. Host talk may not report news. The rework loosens none of this.
- **B1.** More findings, dates, story groups, and the prompt fixes.

So the rework widens what may come in, and keeps the strict check on what may be said.

## The four parts

| Part | What | Status |
|---|---|---|
| R1 | A big vetted outlet list, used by the door | Done (this note) |
| R2 | An AI judge for domains that are not on the list | Planned |
| R3 | Read the full article, not only the headline | Planned |
| R4 | Posts from official X accounts again | Planned |

## Before and after R1

| | After A1 | After R1 |
|---|---|---|
| Domains a finding may come from | 49 | 695 |
| Outlets with beats and a type | 0 | 680 |
| Forum, reader-blog and press-release parts cut out of listed sites | 0 | 58, on 46 outlets |
| Domains the web search may look at | 49 | 49 (R2 changes this) |
| New model or network calls | | none |
| Tests | 93 | 106 |

## R1: the outlet list

### Commits

| Commit | What it does |
|---|---|
| 06bd113 | The door can cut parts of a listed site out: forums, reader blogs, press releases. |
| 474517e | `sources/outlets.json`: 680 outlets, and `server/pipeline/outlets.js` to read and check them. |
| 8d9002d | The episode uses the whole list at the door. The web search still asks the 49 hand-checked domains. |

The docs came last, in their own commit.

### What changed

1. **The list.** `sources/outlets.json` holds 680 outlets on 695 domains. Each outlet has:
   - an `id` and a `name`
   - `domains`: the sites it publishes on
   - a `country` (`INT` for international, `EU` for the EU's own bodies) and `languages`
   - `beats`: the subjects it covers, from a fixed set of 28 (space, ai, crypto, local, …). The top of the file explains each one. A `local` outlet also has a `region`.
   - a `type`: news, wire, trade, official, science or company. The top of the file explains each one too.
   - optionally `feeds`, `x_handles` and `exclude`

   Every outlet from the older lists (`trusted-domains.json`, `registry.json` and `sources/topics/*.json`) is merged in, with its feeds. Nothing vetted before is lost, and a test checks that.

2. **Reading the list.** `server/pipeline/outlets.js` reads the file once and offers four functions:
   - `listedDomains()`: every domain, once each
   - `excludedAddresses()`: every excluded part
   - `outletsForBeat(beat, { language, country })`: for example, the German outlets that cover space. R2 and later work can use it to pick outlets for a topic.
   - `outletProblems(outlet)`: what is wrong with one entry, in plain sentences. The tests run it on every entry.

3. **Exclusions** (`checker/trust.js`). A listed domain trusts every page under it, subdomains included. But some good outlets also host pages their newsroom did not write: heise's reader forum at `heise.de/forum/`, the reader blogs at `blogs.timesofisrael.com`, paid press releases at `apnews.com/press-release/`. An outlet's `exclude` lists those parts. There are two kinds of entry:
   - A host, like `forums.macrumors.com`, cuts out that host and everything under it.
   - A host and a folder ending in `/`, like `heise.de/forum/`, cuts out that folder and everything below it. It does not cut out `heise.de/forumsregeln/`.

   A page in an excluded part counts as not on the list, so an exclusion can only make the door stricter. `exclusionFor()` reads addresses carefully: capital letters, `%6F`-style escapes, doubled slashes and `../` do not slip past it.

4. **The door uses the list** (`episode.js`). `vettedDomains()` is now the outlet list plus the older lists. Every finding still goes through `keepTrusted()`, which now also gets the exclusions: feed items, Google News items, web-search results and official posts.

5. **The web search is unchanged.** One OpenAI web search accepts at most 100 domains (`MAX_SEARCH_DOMAINS`). The list has 695, and an alphabetical cut would be arbitrary. So the search still asks the 49 hand-checked domains (`handCheckedDomains()`), and whatever it finds still goes through the door with the full list. R2 removes the domain filter from the search.

### Who made the list

**Claude Code generated this list from its own knowledge, without opening any website. A second Claude Code pass reviewed it the same day. No person has checked it yet. People must review it.**

That second pass made these changes:
- removed four outlets
- removed two X handles it was unsure of
- fixed a few rows
- added the exclusions

But a model's memory can be wrong or out of date. Until a person has checked an entry, treat it as a good first guess, not as a fact. `docs/SOURCES.md` says how to check an entry. The file's `reviewed_by` field records who did.

The feeds are the exception. They were copied only from the older lists, where each feed was opened by hand on 2 December 2026.

### What is on it

By type:

| Type | Outlets | What it means |
|---|---|---|
| news | 241 | A newsroom with its own reporters |
| trade | 191 | Specialist press for one field: space, tech, games, finance and so on |
| official | 150 | Governments, parliaments, courts, agencies, statistics offices, central banks, leagues |
| company | 40 | A company, an industry group or a press-release service, speaking for itself |
| science | 33 | Journals, academies, universities, research institutes |
| wire | 25 | News agencies: Reuters, AP, AFP, dpa, ANP and others |

By language (an outlet can have several): English 479, German 145, Dutch 66, French 43, and 15 more languages with a few outlets each. By country: US 193, Germany 122, UK 74, international 60, Netherlands 59.

Every beat has at least 8 outlets. General news has 171, space 34, crypto 8. The local beat has 55 outlets, each with its region.

### What was left off on purpose

- **Platforms where anyone can publish**: X, YouTube, Facebook, Instagram, TikTok, LinkedIn, Reddit, Medium, Substack, WordPress.com, Blogspot, GitHub and Wikipedia. A listed domain trusts every page under it, and on these sites strangers write most of the pages. A test checks that none of them is listed.
- **Whole big-company domains**: google.com, apple.com, amazon.com and microsoft.com. They host app listings, help forums and seller pages. Their newsrooms are listed instead: `blog.google`, `news.microsoft.com`, `aboutamazon.com`, `nvidianews.nvidia.com` and `about.fb.com`.
- **Aggregators**: Google News, Yahoo and MSN. They pass on other outlets' stories. For a Google News item, the door checks the outlet behind it.
- **Outlets that closed, changed hands or are mostly uploads**, as far as the model knows:
  - Voice of America and Climate.gov, both mostly shut down in 2025
  - Polygon, sold and cut back in 2025
  - Tes, which is mostly teaching material that users upload
- **Unsure ones**, such as boerse.de: a finance portal that also sells financial products.

### Tests

There are 13 new tests, and all run offline.

`test/outlets.test.js` (7):
- every entry is well formed, and there are at least 300
- the shape check catches a broken entry, including bad exclusions
- no domain, id or X handle is listed twice
- every domain and feed from the older lists is still there
- no platform where anyone can publish is listed
- the exclusions:
  - each sits on a listed site
  - none removes a whole listed domain or a checked feed
  - they work with the real list
- every beat has at least 5 outlets, and a lookup by beat finds the right desks by language and country

`test/exclusions.test.js` (4):
- how an exclusion matches: hosts, folders, capitals, escapes, doubled slashes and `../`
- the door turns away excluded pages, through Google News too
- an exclusion can only make the door stricter
- Google News drops an item from an excluded host

`test/trust.test.js` (2 new tests, 1 changed):
- A New York Times item now reaches the writer, though it is only on the new list. A Times of Israel reader blog does not. The web search is still sent the 49 hand-checked domains.
- A whole episode: an Ars Technica forum post on the space shelf is turned away, and the article next to it is kept. This test fails if the exclusions are not passed to the door. That was checked by removing them for one run.
- Changed: the "live list" test now expects the outlet list plus the older lists, with at least 300 domains.

### Cost and time

- **Money: nothing new.** R1 adds no model call and no network call.
- **Time, measured on this machine:**
  - Reading and parsing the 133 KB list takes about 4 ms, once per server start.
  - Building the domain lists takes about 1 ms per episode.
  - The door takes about 3 ms for 24 findings. An episode runs it about four times, so about 12 ms in all.

  Against a 30-second budget, that is nothing. If the list grows to many thousands of domains, turn it into a lookup table.
- **Probably fewer web searches (estimate, not measured).** Before R1, most Google News items were turned away, because only 49 domains passed. Now items from 695 domains pass. So "fewer than 4 findings about the question" happens less often, and the paid web search runs less often. It costs about 1–2 cents and takes up to 8–20 seconds.
- **The writer (estimate).** More episodes now reach the 10, 16 or 24 findings that B1 allows. B1 put that at about +0.05 cent and +0.5–1 s. R1 makes it happen more often. It does not make it cost more.
- **Latency.** The worst path is unchanged. Episodes that no longer need the web search are shorter.

### Risks

- **A domain can be wrong.** It came from memory. A wrong domain either does nothing, because no such site exists, or, worse, it trusts someone else's site.
- **Domains change hands.** An outlet closes, and a spam site buys its domain and copies its look. The list would still trust it. People should check the list now and then. R2's judge will not look at listed domains.
- **Subdomains and paths inherit trust.** The exclusions cover the forums, reader blogs and press-release sections the second pass knew of, not every one that exists. A finding from a part nobody noticed still passes. When the log shows one, add it to that outlet's `exclude`.
- **Through Google News, folder exclusions cannot be checked.** A Google News item gives only the outlet's home address (`https://apnews.com`), not the page. So `apnews.com/press-release/` cannot be seen there. Host exclusions such as `blogs.timesofisrael.com` do work. R3 resolves the redirect and can then check the real page.
- **Listed is not the same as true.** Official and company sources speak for themselves. The file says a company's line must say who said it ("SpaceX says …"). The gate does not enforce that for company outlets yet, only for social posts (`socialLineAttributes()`). That is review A2, item 4.
- **More headline-only findings until R3.** Google News gives a headline, not the article. B1 tells the writer to say no more than the headline says, and the gate checks numbers against it. Briefings may feel thin until R3 reads the article.
- **The web search asks only the 49 hand-checked domains** until R2. On a topic those outlets do not cover, the search can still come back thin.
- **The X handles come from memory.** None is used yet. R4 will use them, so check them first.
- **Cointelegraph** was on the older list, so it stays. Its record with sponsored content is mixed. Its press releases are excluded, but a person should decide whether it stays.
- **A long list is hard to review.** Checking 680 entries takes a person a few hours. Start with the outlets that come up most in real episodes. `sources_checked` and the log line "the trusted-domain door turned away …" show which ones.

## R2 to R4: the plan

None of this is built yet. All numbers are estimates.

### R2: an AI judge for the rest

Domains that are not on the list are no longer dropped at once. One batched call to a small model (`gpt-5-nano`, or the model in `OPENAI_JUDGE_MODEL`) judges all of an episode's unknown domains together. It blocks only clearly unreliable sources: fake news sites, content farms, sites that copy others. `sources/blocklist.json` holds domains that are always blocked. Answers are cached on disk for 30 days, in a folder git ignores, so each domain is judged about once a month.

If the judge takes more than 3 seconds, a real `AbortSignal` cancels the request; the code does not just stop waiting. On a timeout or an error, the items are kept and marked `unverified_outlet: true`, so the writer and the listener can be told. The web search no longer gets `allowed_domains`.

- Cost: about 0.01–0.02 cent on an episode with new domains, 0 when cached. Check the current price of the nano model.
- Time: up to 3 s on an episode with new domains, 0 when cached.

### R3: read the full article

For the top findings, the article pages are fetched in parallel, with real cancels. Each page gets at most 2.5 s, and all of them together about 4 s. The text is pulled out with `@mozilla/readability` and `jsdom`, or with a small extractor of our own, and is cut to about 1,200 characters per finding. Google News links are resolved to the real page first, so folder exclusions can be checked there too. If a page fails, the finding keeps its headline or blurb. The article text counts as evidence for the B3 gate, so a number in the article may be said.

- Cost: about 3,000–7,000 more input tokens for the writer. At $0.25 per million (review 4.1), that is about +0.08–0.18 cent.
- Time: up to +4 s for the pages, and about +0.5–1 s for the writer's longer input.

### R4: X posts again

Official posts are allowed again, and the accounts in `x_handles` come first. Posts from other accounts go to the judge, or are marked unverified. A post is still only "SpaceX says …", never a fact (`socialLineAttributes()`). The X API is paid, so it stays off unless both `SOCIAL_SOURCES=true` and `X_BEARER_TOKEN` are set.

- Cost: the X API plan, plus a few hundred writer tokens. Nothing while it is off.
- Time: one X request with a short timeout, running alongside the feeds.

### Staying under 30 seconds

The judge (R2) and the article pages (R3) both need only the list of findings, so they can run at the same time. Together they add about 4 s, not 7 s. On an episode where R1 makes the web search unnecessary, the time saved is larger than that.

The slow case is a new niche topic that needs the web search. The review found it can take about 31.5 s before the writer even starts. R2 and R3 must give that case less time. For example, they can skip the article pages when the search has used most of the budget. C1 (start the search at second 0, and cache it) then brings that case under 30 s.

## Words used

- **Domain**: the name of a site, like `bbc.co.uk`. A **subdomain** is a name under it, like `news.bbc.co.uk`.
- **Finding**: one sourced fact the writer may use.
- **The door**: `keepTrusted()` in `checker/trust.js`. Every finding passes through it before the writer sees it.
- **The gate**: `reviewBriefingScript()` in `checker/briefing-gate.js`. It checks every line the writer wrote before the voice reads it out.
- **Beat**: a subject an outlet covers regularly, like space or local news.
- **Wire**: a news agency that sells its reports to other newsrooms.
- **Trade press**: papers and sites for one field, like SpaceNews for spaceflight.
- **Exclusion**: a part of a listed site whose pages do not count, such as a forum.
- **Redirect**: a link that only forwards you to another address. Google News links work this way.
- **Cache**: a saved answer, reused so the same question is not asked twice.
- **AbortSignal**: a JavaScript object that cancels a network request. A timer alone only stops the waiting. The request keeps running and may still be billed.
