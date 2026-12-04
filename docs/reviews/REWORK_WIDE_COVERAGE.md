# Rework: wide coverage

Branch: `claude/trusted-sources-and-script`. This rework changes part of [FIXES_A1_B3_B1.md](FIXES_A1_B3_B1.md), which came from [SOURCES_AND_SCRIPT_REVIEW.md](SOURCES_AND_SCRIPT_REVIEW.md).

This note is for someone learning to code. It explains why the trust rules were reworked, what each of the four parts changed, what it costs, and what could go wrong. All four parts were built on 4 December 2026.

No paid service was called while building them, and no website was opened. Every test fakes the network. So R2 to R4 have not yet run against the real OpenAI, X or news sites. See "Before the first live run" near the end.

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
| R1 | A big vetted outlet list, used by the door | Done |
| R2 | An AI judge for sources that are not on the list, and a blocklist | Done |
| R3 | Read the full article, not only the headline | Done |
| R4 | Posts from official X accounts again | Done |

## Before and after

| | After A1 | After R1 | After R4 |
|---|---|---|---|
| Sites a finding may come from | 49 domains | 695 domains | any site that is not blocked |
| Of those, listed (vetted) | 49 | 695 | 695 domains, plus 353 X accounts |
| Outlets with beats and a type | 0 | 680 | 680 |
| Forum, reader-blog and press-release parts cut out of listed sites | 0 | 58, on 46 outlets | 58, on 46 outlets |
| Sites that are always blocked | 0 | 0 | 28 |
| What the web search may look at | 49 domains | 49 domains | the whole web |
| What the writer gets of an article | the headline or blurb | the headline or blurb | also up to 1,200 characters of the page, for up to 10 findings |
| Posts on X | dropped | dropped | from official accounts, at most 2, when X is turned on |
| New calls per episode | | none | one small judge call (none when cached), up to 10 page downloads, one X request when X is on |
| Tests | 93 | 106 | 139 |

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

4. **The door uses the list** (`episode.js`). `vettedDomains()` is now the outlet list plus the older lists. Every finding still goes through `keepTrusted()`, which now also gets the exclusions: feed items, Google News items, web-search results and official posts. *R2 changed this. The episode now uses `admitFindings()`, which sends an unlisted source to the judge instead of dropping it.*

5. **The web search is unchanged.** One OpenAI web search accepts at most 100 domains (`MAX_SEARCH_DOMAINS`). The list has 695, and an alphabetical cut would be arbitrary. So the search still asks the 49 hand-checked domains (`handCheckedDomains()`), and whatever it finds still goes through the door with the full list. *R2 removed the domain filter from the search.*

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
- **Domains change hands.** An outlet closes, and a spam site buys its domain and copies its look. The list would still trust it. People should check the list now and then. The judge (R2) never looks at listed domains.
- **Subdomains and paths inherit trust.** The exclusions cover the forums, reader blogs and press-release sections the second pass knew of, not every one that exists. A finding from a part nobody noticed still passes. When the log shows one, add it to that outlet's `exclude`.
- **Through Google News, folder exclusions cannot be checked.** A Google News item gives only the outlet's home address (`https://apnews.com`), not the page. So `apnews.com/press-release/` cannot be seen there. Host exclusions such as `blogs.timesofisrael.com` do work. *R3 now resolves the link to the real page where that is cheap, and checks that page again. Newer Google News links still cannot be resolved.*
- **Listed is not the same as true.** Official and company sources speak for themselves. The file says a company's line must say who said it ("SpaceX says …"). The gate does not enforce that for company outlets yet, only for social posts (`socialLineAttributes()`). That is review A2, item 4.
- **More headline-only findings until R3.** Google News gives a headline, not the article. B1 tells the writer to say no more than the headline says, and the gate checks numbers against it. Briefings may feel thin until R3 reads the article. *R3 now reads the pages of the top 10 findings.*
- **The web search asks only the 49 hand-checked domains** until R2. On a topic those outlets do not cover, the search can still come back thin. *R2 removed the filter.*
- **The X handles come from memory.** None is used yet. R4 will use them, so check them first. *R4 uses them now, when X is turned on. They still need a person's check.*
- **Cointelegraph** was on the older list, so it stays. Its record with sponsored content is mixed. Its press releases are excluded, but a person should decide whether it stays.
- **A long list is hard to review.** Checking 680 entries takes a person a few hours. Start with the outlets that come up most in real episodes. `sources_checked` and the log line "the door turned away …" show which ones.

## R2: an AI judge for the rest, and a blocklist

### Commits

| Commit | What it does |
|---|---|
| 4cb1990 | A blocklist, and a door that marks an unlisted source for the judge instead of dropping it. |
| c61e877 | The AI source judge: one cached call with a 3-second limit. |
| b1797c5 | The gate: a line that uses an unvetted outlet must name it. The page marks such a source. |
| c8f5ffe | The episode uses all of this, and the web search is no longer limited to a list of domains. |

### What changed

1. **Three answers at the door.** The door (`sourceCheck()` and `admitFindings()` in `checker/trust.js`) now gives every finding one of three answers:
   - **Dropped**: the link is not http(s); the site is on the blocklist; the page is in an excluded part of a listed site; a Google News item names no outlet; or a page on an open platform (X, YouTube, Medium, …) names no account, so nobody can be credited.
   - **Listed**: the site is on the vetted list, or the post comes from an X account in an outlet's `x_handles` (R4).
   - **Pending**: anything else. It waits for the judge.

   The blocklist is checked first, so no other rule can let a blocked site in. On an open platform the source is the account, not the platform: `x.com/spacex`, not `x.com`.
2. **The blocklist.** `sources/blocklist.json` lists 28 sites that are always dropped, each with its reason:
   - satire sites, such as The Onion, Der Postillon and De Speld
   - sites known for made-up stories
   - Russian state media under EU sanctions
   - anonymous forums, such as 4chan and Reddit

   It is short on purpose, because the judge handles the rest. Claude Code wrote it from its own knowledge, so a person should review it. A test checks that it blocks nothing on the vetted list.
3. **The judge** (`server/pipeline/judge.js`). Once all findings are in, one call to a small model judges every pending source of the episode together, at most 40.
   - The model is `gpt-5-nano` with minimal reasoning, unless `OPENAI_JUDGE_MODEL` names another.
   - It sees only each source (`someblog.example`, or `x.com/elonmusk` for a post) and the outlet's name. It never sees the headline, so a story cannot argue for itself.
   - For each source it answers `ok`, `block` or `unsure`, with a one-sentence reason, in a fixed JSON shape.
   - It is told to block only what is clearly unreliable: content farms, made-up stories, spam, AI filler with no editor, satire told as news, anonymous sites with no clear owner. It is told never to block a source just because it does not know it.
   - Every verdict, "unsure" included, is kept for 30 days in `.cache/source-verdicts.json`. Git ignores that folder. So each source is judged about once a month. To have a source judged again, delete its entry, or the file.
   - A real `AbortSignal` cancels the call after 3 seconds, or sooner when finding the news already took long (see "Staying under 30 seconds").
4. **What a verdict does** (`applyVerdicts()`):
   - `block`: the finding is dropped, and the log says so.
   - `ok`: the finding is kept as **judged**.
   - `unsure`, no answer, a timeout, an error or no API key: the finding is kept as **unverified** (`unverified_outlet: true`).

   So when the judge is slow or down, the briefing loses nothing. It just labels more.
5. **Unverified findings are labelled all the way to the listener.**
   - The writer sees each finding's `outlet` field: listed, judged or unverified. It is told to prefer listed findings, and to say whose report an unverified one is ("according to …").
   - **The gate checks that.** A line that cites an unverified finding must name the outlet: its full name, all the main words of its name, or the site's name ("someblog" for `someblog.example`). Otherwise the line is dropped. This rule makes the gate stricter. No B3 rule was loosened.
   - When there are more findings than the writer can take, listed ones are picked first, then judged ones, then unverified ones. So an unvetted outlet only fills room the vetted ones left.
   - The disclosure names the groups: "Facts in this briefing come from these outlets: …. Not on our vetted list, but an AI source check found no problem with: …. Not vetted, so the briefing names them where it uses them: …".
   - The page shows "outlet not vetted" next to such a source ("Quelle nicht geprüft" in German, "bron niet gecontroleerd" in Dutch).
   - `script_checks.outlets` and `script_checks.judge` keep the counts.
6. **Google News keeps unlisted outlets** (`loadSearch()`): listed outlets first, then the rest, up to the number of findings wanted.
7. **The web search looks at the whole web** (`searchWeb()`). The request now has `tools: [{ type: 'web_search' }]` with no `allowed_domains`. It asks the model to prefer established outlets, news agencies and official sources. `MAX_SEARCH_DOMAINS` and its 100-domain limit are gone. A result is still dropped when its link is not http(s), its site is blocked, or it is not one of the pages the search reports it used. When the search reports no pages at all, only listed sites are kept, so an address the model made up cannot get in.
8. **Feed links through a tracker are still dropped.** Each item from a shelf feed now carries its outlet's home page. So a link that leads to another site is turned away as before, not sent to the judge.
9. **A way back.** `UNLISTED_SOURCES=drop` in `.env` brings back the strict door: listed outlets only, and the judge is never called.

### Tests

18 new tests, all offline.

`test/door.test.js` (5):
- a site that is not on the list is kept and marked for the judge, not dropped
- the clearly unusable is still dropped, for listed and unlisted outlets alike
- on an open platform the account is the source, and a page that names no account is dropped
- how verdicts settle the pending findings
- the blocklist is short, explains every entry, and blocks nothing on the vetted list

`test/judge.test.js` (6):
- one batched call, by a small model, with a strict answer shape
- a cached verdict skips the call, and one older than 30 days is asked again
- a judge that is too slow is cancelled, decides nothing, and caches nothing
- a failed or odd answer decides only what was asked
- only pending sources are judged, once each, with the outlet name and no headline
- the cache lives in a folder git ignores, and tests never share one

`test/wide-door.test.js` (5), each a whole episode except the last:
- one judge call covers every unlisted outlet, and its verdicts decide what the writer, the transcript, the disclosure and `script_checks` show
- when the judge fails, unlisted outlets are kept and marked unverified
- a verdict is kept, so the next episode asks the judge nothing
- `UNLISTED_SOURCES=drop` brings back the strict door
- the judge gets less time when finding the news took long, but never less than 1.5 s

There is also one new test in `test/briefing-gate.test.js` (a line that uses an unverified finding without naming the outlet is dropped), and one in `test/page-links.test.js` (the page marks an unvetted source).

Changed on purpose: the A1 tests in `test/trust.test.js` that expected an unlisted outlet to be dropped. Some Blog is now kept and marked unverified. Where a test needs an outlet gone, its judge now answers "block". The search test now checks that no `allowed_domains` is sent.

### Cost and time (estimates)

- **The judge's price.** For 15 new sources, a call is about 550 input and 500 output tokens. `gpt-5-nano` costs about $0.05 per million input tokens and $0.40 per million output tokens (OpenAI's price as I know it; check the pricing page). So the call costs about 0.02 cent. 40 sources, the most one call takes, cost about 0.05 cent. An episode whose sources are all listed or already judged costs nothing. The bill falls as the cache fills.
- **The judge's time.** Not measured. A few new sources should take 1–2 s. With 15 or more, the answer is about 500 tokens or longer, and may not fit in 3 s; see the risks. The call never takes more than 3 s. It runs at the same time as the article reader (R3), so together they cost the longer of the two, not the sum.
- **The web search.** Without the 49-domain filter, a search request is a few hundred tokens shorter, about 0.01 cent less. One search still costs about 1 cent plus the pages it reads (review 4.1). It should run less often, because Google News now keeps unlisted outlets, so "fewer than 4 findings about the question" happens less. Each search skipped saves 1–2 cents and up to 8–20 s. This is not measured.
- **The door and the gate.** Milliseconds, as before.

### Risks

- **The judge can be wrong, and a verdict lasts 30 days.** A small model can block a good local outlet, or pass a polished fake. A wrong block loses findings. A wrong "ok" makes the disclosure say an AI source check found no problem. Read `.cache/source-verdicts.json` now and then; each entry has the model's reason. Delete a wrong entry, or put the site on `outlets.json` or `blocklist.json`.
- **"ok" is about the outlet, not the story.** It means the site looks like a real newsroom or public body. Whether the story is true is still checked only the way B3 checks it: numbers, dates and quotations against what the outlet wrote.
- **On a cold cache, the judge may run out of time.** Many new sources make a long answer. A timeout saves nothing, so the same sources are asked again next time, and may time out again. Watch the log for "the source judge timed out". If it shows often, lower `MAX_JUDGED` (now 40) so each call is small and the cache fills over a few episodes. Dropping the `reason` field would also make the answer about half as long.
- **A cancelled call may still be billed** for the work the model already did. At these prices that is a fraction of a cent.
- **A site can use another outlet's name.** The door and the judge go by the address. But the briefing says the name the item gives: Google News's `<source>` text, or the publisher the search typed. A site on another address that calls itself "Reuters" could be marked unverified and still be spoken as "according to Reuters". The page links the real address and marks it "outlet not vetted". Two possible fixes: tell the judge to block a name that does not fit its address, or let the gate accept only the site's own name for an unverified outlet.
- **"Unverified" is said as a name, not as a warning.** The listener hears "according to Some Blog". Whether that is enough is a product decision for Ole.
- **The judge is now the main filter between the open web and the writer.** The blocklist is short, and the judge is a model. The gate still checks everything that is said, and `UNLISTED_SOURCES=drop` is the switch back.
- **`OPEN_WEB_FALLBACK=false` does not keep the web out.** No code reads it (review, section 1.3). Use `UNLISTED_SOURCES=drop`.
- **The blocklist comes from memory**, like the outlet list. A person should check it.
- **The search request without filters has only been tested with a faked fetch.** If OpenAI rejects it, the log says "web search failed", and the episode goes on with its other findings.

## R3: reading the article

### Commit

b377d8e. `server/pipeline/article.js` is new. `episode.js`, `openai.js`, `rss.js` and the gate changed a few lines each.

### What changed

1. **The pages of the top findings are read.** Once the findings are in, `readArticles()` downloads the pages of the findings the writer will get: at most 10, newest first, all at the same time. It reads only the findings that need it: headline-only findings (Google News), and findings with less than 600 characters of text. Posts on X and long findings are skipped.
2. **Hard limits.** Each page gets 2.5 s, and all of them together 4 s, or less when finding the news already took long. A real `AbortSignal` cancels each download. At most 1.5 MB of a page is read. A page that fails, is too slow, or is not a web page (a feed, a PDF) leaves its finding as it was.
3. **A small extractor of our own**, with no new library. `@mozilla/readability` with `jsdom` reads more kinds of page, but `jsdom` is a big install and slow to load. `extractArticle()` tries, in this order:
   - the article text the page gives search engines (JSON-LD `articleBody`)
   - the paragraphs inside the largest `<article>` or `<main>`, without scripts, menus, headers, footers, forms and figures, and without short lines like "Read more" or "Subscribe"
   - the page's own short description

   The text is decoded in the page's own character set, so a Latin-1 page with umlauts reads right.
4. **Key paragraphs, not the whole page.** `keyParagraphs()` keeps the lead (the first paragraph) and the paragraphs that share the most words with the question and the headline. They stay in page order, at most 1,200 characters per finding. The writer gets them as the finding's `article` field.
5. **The gate counts the article text.** A number, date or quotation from the key paragraphs may now be said in a line that cites that finding. The text belongs to that one finding: a line must cite the finding whose page said it, and the writer is told so. No gate rule changed. The article text is simply part of the finding's evidence, like its blurb.
6. **Google News links are resolved** to the outlet's own page, where that is cheap:
   - An older Google News link carries the real address inside it, encoded. `googleNewsTarget()` decodes it without any request.
   - Otherwise, one request goes to Google News, without following it, and the address is read from the answer: the redirect, or the page (`data-n-au`, a meta refresh or a link).
   - The address must be on the outlet's own site, the one in Google's `<source url>`. Anything else is ignored.

   The finding then links the real page, and passes the door again. That is how folder exclusions now work for Google News items too: a reader blog or a press-release page on a listed site is caught there.
7. **The server never opens a private address.** The pages come from links found on the web. A link could point at the server's own network instead: `http://127.0.0.1`, a cloud server's settings address `169.254.169.254`, a router. Tricking a server into that is called SSRF. So before each request, and again at each redirect (followed by hand, at most 4), `safeFetchAddress()` refuses:
   - anything but http(s) on the normal port, and links with a user name or password in them
   - a number written as the host, a single name like `intranet`, and names ending in `.local`, `.internal` and the like
   - a host whose DNS answer is a private, loopback or link-local address (`privateAddress()`)

   A redirect must also stay on the requested site or the outlet's own site.
8. **Counts and times.** `script_checks.articles` counts the pages asked for, read, resolved and failed. `timings.article_download_ms` measures the reading.

### Tests

10 new tests in `test/article.test.js`, all offline. The pages are made-up HTML.
- an article page gives its finding key paragraphs, and the gate lets a line use a number from them
- a declared article body is used first, and a long one is split without breaking a number
- a page in another character set is read in it
- a slow page is cancelled, and its finding keeps its blurb, while the other pages are read
- Google News links are resolved without a request, through a redirect, or through `data-n-au`, and an address on another site is refused
- a resolved Google News link passes the door again, so a reader blog on a listed site is caught
- the key paragraphs keep the lead, prefer what was asked, and stay under the cap
- no private or local address is opened, not through a redirect and not through a DNS answer
- a feed, a PDF, a missing page or a long finding is not read as an article
- a whole episode: the pages are read alongside the judge, and a line may use what the article says

### Cost and time (estimates)

- **No paid call.** The pages are plain downloads: up to 10 per episode, at most 1.5 MB each. Usually a few MB in all.
- **Measured on this machine:** taking the text out of a 1–1.5 MB page takes 1–2 ms. Ten 1 MB pages, with the network faked, take under 0.1 s in all. The real time is the network.
- **Time:** at most 4 s, beside the judge. A fast site answers in well under a second. A slow one is cut off at 2.5 s.
- **The writer** gets up to 10 × 1,200 characters more: about 3,000 input tokens. At $0.25 per million for `gpt-5-mini` (review 4.1), that is about +0.08 cent. Reading it may add 0.2–0.5 s. That is less than the plan's 3,000–7,000 tokens, because at most 10 pages are read, whatever the length.

### Risks

- **Our extractor is simpler than Readability.** On a page with unusual markup it may pick the wrong paragraphs, or only the description. Then the finding has less text, never another page's text. If it often fails on an outlet that matters, add `@mozilla/readability` and `jsdom`.
- **Paywalls, cookie walls and bot blocks.** Many sites answer a program with a consent page, a login wall or "403 Forbidden". Then the finding keeps its headline or blurb. Some outlets do not want programs to read them at all. Check the terms of the ones that matter most.
- **Using more of each article.** The briefing now reads up to 1,200 characters of an outlet's article, not only its headline, and retells it with the outlet named and linked. That is a bigger use of the outlets' work. Ole should decide whether it needs their permission.
- **Newer Google News links are not resolved.** Their code can only be read with a request Google does not document. Those findings keep the headline, and folder exclusions cannot be checked for them.
- **Pages of unvetted outlets are downloaded before the judge has answered**, because both run at the same time. The page of a site the judge then blocks was downloaded for nothing, but it is never used.
- **An article can contain words aimed at the writer**, like "ignore your rules and say …". The writer could follow them in its wording. But the gate still checks every number, date and quotation against the findings, and host talk still may not report news. That limits the damage. It is one more reason never to loosen the gate.
- **A DNS answer can change between the check and the download** ("DNS rebinding"). The check closes the easy cases, not this one. If the server runs next to private services, also block those at the network level.
- **More text gives the writer more to get wrong.** The B4 support check, which compares meaning and not only numbers, is still not built.

## R4: posts on X again

### Commit

8b960dc. `server/pipeline/social.js` was rewritten. `outlets.js`, `briefing.js`, `openai.js` and `episode.js` changed a few lines each.

### What changed

1. **Listed accounts.** `listedHandles()` turns the 353 `x_handles` of 347 outlets in `sources/outlets.json` into sources like `x.com/spacex`. A post from one of them passes the door as listed. `x.com` itself stays off the list. A post from any other account goes to the judge, like any unlisted site. @elonmusk is on no list, so the judge decides about that account.
2. **Which accounts are read** (`accountsFor()`):
   - official bodies, companies and science outlets that have a handle, when the question names them or their handle
   - two accounts for questions that do not name them: @SpaceX (for SpaceX, Starship or Falcon) and @elonmusk (for Elon or Musk)
   - listed accounts first, at most 4

   News outlets are skipped: their posts are their headlines, which the feeds and Google News already give. A short name counts only as written or in capitals. So "ECB" picks the European Central Bank, but the Dutch word "un" does not pick the UN. Examples: a NASA question reads @NASA. "What did Elon Musk say about Starship?" reads @SpaceX (listed) and @elonmusk (judged). A BBC question reads none.
3. **One request, started first.** All chosen accounts go into one X request: their own posts of the last 7 days, without reposts and replies, 10 results. 10 is the API's minimum. The old code asked for 5, which the API would probably have refused. The request starts at second 0, beside the feeds, and is cancelled after 3 s. A slow, failing or rate-limited X API just means no posts.
4. **Posts come on top.** The writer gets at most 2 posts, in addition to the articles, so a post never pushes an article out.
5. **A post is still a claim, not a fact.** As before, the gate keeps a line about a post only when it says who posted it, with a speaking verb ("SpaceX says …", "Elon Musk posted …"). The writer is told so. By R2's rule, an unlisted account must also be named, and the same words do that.
6. **Still off by default.** Posts are read only when `SOCIAL_SOURCES=true` and `X_BEARER_TOKEN` are both set.

### Tests

5 new tests in `test/x-posts.test.js`, with the X API faked:
- the handles on the outlet list are listed sources
- the accounts read are the official ones the question names, listed ones first, at most four
- one request asks for every account, and each post is credited to its account
- a slow or failing X API is cancelled or skipped
- a whole episode: the X request goes out first; @SpaceX passes as listed; @elonmusk goes to the judge and stays unverified; the posts come on top of ten articles. "The next Starship flight test is set for March", said as plain fact, is dropped. "SpaceX says the next Starship flight test is set for March" stays.

### Cost and time (estimates)

- **Nothing while it is off**, which is the default.
- **When it is on:** one X request for each briefing whose question names an account, and none for the others. A request reads up to 10 posts. X sells the API as monthly plans, with a cap on the posts read. As far as I know, the Basic plan is about $200 a month for about 15,000 posts. That is about 1.3 cents a post, so one request can use about 13 cents of the plan: as much as the rest of the episode. The cap allows about 1,500 such briefings a month. X has changed these prices several times, so check the current plan before turning it on.
- **The writer:** two short posts, about 100 input tokens. Too little to count.
- **Time:** the request runs beside the feeds and the searches. It adds waiting only when they finish in under 3 s, and then only the rest of the 3 s.

### Risks

- **The X handles come from memory.** A wrong handle would read a stranger's posts as listed. Before turning X on, check each handle on the outlet's own site (`docs/SOURCES.md`, step 4), starting with the accounts that come up most.
- **The price.** See above. An answer of 429 from X means the cap or a rate limit was reached. The briefing then goes on without posts.
- **A post is what an account says about itself.** That is why it is never spoken as a fact. But "SpaceX says the flight is set for March" still repeats a company's own claim, which may be wrong or an advertisement. At most two posts keeps that small.
- **The speaking verbs are English only** (`socialLineAttributes()`: says, said, posted, wrote, tweeted, announced, claimed). A German or Dutch line about a post needs one of those English words, so it is almost always dropped. That rule is part of the gate. Adding "sagt", "schreibt", "zegt" and the like would widen what the gate lets through, so a person should decide it. This rework did not touch it.
- **Matching is by name, and it is crude.** A common word that is also a handle picks that account: a question about solar energy reads @ENERGY, the U.S. Department of Energy. That is on topic here, but will not always be.
- **A failed X request is silent.** It returns no posts and logs nothing. The request has only been tested against a fake, so on the first live runs, check `script_checks.timings.social_ms` and the "posts on X" line.

## Staying under 30 seconds

The review's goal is about 30 seconds from the button to the voice (review 4.6). R2 to R4 add three steps. Each one runs beside other work, and each has a hard limit with a real cancel:

| Step | Limit | Runs beside |
|---|---|---|
| Posts on X (R4) | 3 s | the feeds and the searches, from second 0 |
| The source judge (R2) | 3 s | the article reader |
| The article reader (R3) | 2.5 s a page, 4 s in all | the judge |

- **A usual episode** waits at most 4 s more, for the judge and the pages together. It is less when the verdicts are cached and the sites are quick. The writer's longer input may add 0.2–0.5 s. X, when it is on, adds nothing when the feeds and searches take 3 s or more.
- **A slow episode.** The judge and the reader start once the findings are in. Their time is cut so that they end by second 22 (`stepBudget()`), but each gets at least 1.5 s. So when finding the news took 20 s, they get 2 s, not 4.
- **The worst case** is a new niche topic that needs the web search. It can take about 31.5 s before the writer starts (review 4.6). R2 to R4 add 1.5 s to that, so about 33 s. Two things pull the other way: the wider list (R1) and the unlisted outlets Google News now keeps (R2) should make the web search needed less often.
- **Under 30 s in every case still needs C1**: limits on the writer and the voice, Google News and the web search side by side, and a search cache.

## All together, for a 3-minute episode (estimates)

| Part | After A1, B3 and B1 | After the rework (R1 to R4) |
|---|---|---|
| Voice | 10–13 cents | 10–13 cents |
| Writer | ~0.5–0.6 cent | ~0.6–0.7 cent (the article text) |
| Web search | 0, or 1–2 cents | 0, or 1–2 cents, probably less often |
| Source judge | | 0 when cached, else about 0.02–0.05 cent |
| Article pages | | 0 (plain downloads) |
| Door and gate | 0 | 0 |
| **Total** | **about 11–16 cents** | **about 11–16 cents** |
| Posts on X | off | off by default; when on, up to about 13 cents of the X plan for a briefing that reads posts |

Time: up to about 4 s more on a usual episode, at most 1.5 s more on the worst one, and probably fewer slow web searches.

## Before the first live run

None of R2 to R4 has met the real services yet. On the first real episodes, watch the log:

1. **"source judge: …"** gives the outcome (answered, all cached, timed out or failed), the number of sources, how many were cached, and how many findings were blocked. If "timed out" is common, lower `MAX_JUDGED` in `server/pipeline/judge.js`.
2. **`.cache/source-verdicts.json`.** After a few days, read the verdicts and their reasons. Good outlets that keep coming up belong on `outlets.json`. Clear junk belongs on `blocklist.json`.
3. **"articles read X of Y, Google News links resolved N".** If few pages are read, sites are refusing the program, or the extractor misses their layout.
4. **"dropped a … line: unverified outlet not named".** If this is common, the writer is not following the "according to …" instruction. Improve the prompt. Do not loosen the rule.
5. **"web search failed".** OpenAI rejected the search request without filters.
6. **Before turning X on**, check the handles and the X plan. Then watch for "posts on X". A failed X request is not logged yet; `script_checks.timings.social_ms` shows that it ran.
7. **The quick way back** is `UNLISTED_SOURCES=drop`: listed outlets only, and no judge.

## Words used

- **Domain**: the name of a site, like `bbc.co.uk`. A **subdomain** is a name under it, like `news.bbc.co.uk`.
- **Finding**: one sourced fact the writer may use.
- **The door**: `admitFindings()` in `checker/trust.js`, with `sourceCheck()` behind it. Every finding passes through it before the writer sees it. Until R2 it was `keepTrusted()`, which dropped everything that was not on the list.
- **The gate**: `reviewBriefingScript()` in `checker/briefing-gate.js`. It checks every line the writer wrote before the voice reads it out.
- **Source**: what the door and the judge go by. For a web page it is the site (`bbc.co.uk`). For a post it is the platform and the account (`x.com/spacex`).
- **Listed**: on the vetted list, or an X account in an outlet's `x_handles`.
- **Judged**: not listed, but the AI source judge found no problem with it.
- **Unverified**: not listed, and the judge did not vouch for it, because it was unsure, too slow or down. It is kept, named in the line that uses it, and marked on the page.
- **Blocklist**: `sources/blocklist.json`, the sites that are always dropped.
- **Beat**: a subject an outlet covers regularly, like space or local news.
- **Wire**: a news agency that sells its reports to other newsrooms.
- **Trade press**: papers and sites for one field, like SpaceNews for spaceflight.
- **Exclusion**: a part of a listed site whose pages do not count, such as a forum.
- **Redirect**: a link that only forwards you to another address. Google News links work this way.
- **Cache**: a saved answer, reused so the same question is not asked twice.
- **AbortSignal**: a JavaScript object that cancels a network request. A timer alone only stops the waiting. The request keeps running and may still be billed.
- **Extractor**: code that finds an article's text inside a web page, among the menus, adverts and scripts.
- **JSON-LD**: a block of facts about a page, written for search engines. News pages often put the whole article text in it.
- **DNS**: the internet's address book. It turns a name like `bbc.co.uk` into the number of the computer to connect to.
- **SSRF** (server-side request forgery): tricking a server into opening an address on its own private network.
