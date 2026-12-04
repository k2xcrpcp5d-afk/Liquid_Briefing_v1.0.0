# Fixes A1, B3 and B1

Branch: `claude/trusted-sources-and-script`. The review these fixes come from: [SOURCES_AND_SCRIPT_REVIEW.md](SOURCES_AND_SCRIPT_REVIEW.md).

This note explains three fixes from that review in plain words, for someone learning to code. For each fix it says what was wrong, what changed, which files changed, which tests were added, what it costs, and what is still open.

> **Rework, 4 December 2026.** Ole decided that A1 cut the sources down too far. The wide-coverage rework keeps B3 and B1 as they are, and replaces A1's short list with a wide door. All four parts are built:
>
> - **R1**: the door takes 695 domains from `sources/outlets.json` and the older lists, and cuts forums, reader blogs and press releases out of them.
> - **R2**: an outlet that is not on the list is no longer dropped. A short blocklist is always dropped. A small AI model, the source judge, decides about the rest. What nobody vetted is kept but marked "unverified", and a line that uses it must name it. The web search is no longer limited to a list of domains.
> - **R3**: the pages of the top findings are read, and the gate counts their text as evidence. Google News links are resolved to the real page.
> - **R4**: posts from official X accounts are back, when X is turned on.
>
> See [REWORK_WIDE_COVERAGE.md](REWORK_WIDE_COVERAGE.md). Below, "the list" means the list as it was before R1, and "the door" means A1's door as it was before R2. Notes in *italics* say what the rework changed.

No paid service was called while building this. Every test fakes the network: `global.fetch` is replaced by a small function that returns made-up answers. No API keys were used. So none of it has run against the real OpenAI or ElevenLabs yet. See "Before the first live run" at the end.

## Four words used below

- **Finding**: one sourced fact the writer may use. It has a statement, a link (`source_url`), an outlet name (`publication`), and now also a date, a language and a story key.
- **The door** (A1): one function that every finding must pass before the writer sees it. It checks the link.
- **The gate** (B3): one function that checks every line the writer wrote, before the voice reads it out.
- **Host talk**: a line that cites no finding, such as the hello, a transition, a short explanation or the goodbye.

## The commits

| Commit | Fix | What it does |
|---|---|---|
| e2a968b | | Adds the review, unchanged. |
| 7f6fda1 | A1 | Adds the door: `checker/trust.js`. |
| 957626b | A1 | Google News: keep only trusted outlets, and read each item's outlet and date. |
| 6f5ec37 | A1 | Web search: only trusted domains, and no findings made from prose. |
| c4be92a | A1 | Every finding passes the door before the writer, and only the outlets used are named. |
| bfe25ea | A1 | Short names like NASA, Mars, ECB, AI and EU count as the subject. |
| 21ef2ca | B3 | The live gate moves into `checker/` and reads German and Dutch numbers. |
| 08e49cb | B3 | The episode speaks only what the gate lets through, and host talk is trimmed first. |
| eda4f4e | B1 | 10, 16 or 24 findings, newest first, grouped into stories. |
| 537b00b | B1 | The hello follows memory, "morning" only in the morning, a lead story. |
| 1b106d2 | C4 | The page opens only http(s) source links. |
| 81064ef | B3 | A test: a year in a finding line must come from its finding. |
| 06bd113 | R1 | The door can cut forums, reader blogs and press releases out of listed sites. |
| 474517e | R1 | `sources/outlets.json`: 680 vetted outlets on 695 domains. |
| 8d9002d | R1 | The door uses the whole list. The web search keeps the 49 hand-checked domains. |
| 4cb1990 | R2 | A blocklist, and a door that marks unlisted sources for the judge instead of dropping them. |
| c61e877 | R2 | The AI source judge: one cached call with a 3-second limit. |
| b1797c5 | R2 | A line that uses an unvetted outlet must name it. The page marks such a source. |
| c8f5ffe | R2 | The episode keeps unlisted outlets for the judge. The web search has no domain list. |
| b377d8e | R3 | The pages of the top findings are read, and Google News links are resolved. |
| 8b960dc | R4 | Posts on X again, with the outlets' own accounts first. |

Tests: 44 before this branch, 93 after the A1, B3 and B1 fixes, 106 after R1, 124 after R2, 134 after R3 and 139 after R4. `npm test` runs them all offline, in about a second.

---

## A1. One door for every finding

### What was wrong

The review found two ways an untrusted outlet could get into a briefing:

1. Google News lists any outlet it likes, and its items were used as they came.
2. The OpenAI web search could use any website. When it answered in plain sentences instead of JSON, that text became a "finding" from "Web", with no link at all.

A trusted list already existed (`sources/trusted-domains.json`, the country shelves in `sources/registry.json`, and the topic shelves). But the code behind the button never checked anything against it.

### What changed

1. **The door.** `checker/trust.js` has `keepTrusted(findings, allowedDomains)`. It keeps a finding only when both of these hold:
   - Its link is an `http://` or `https://` address (`webAddress()`). `javascript:`, `data:` and empty links are refused, even when the host looks like the BBC.
   - The outlet's domain is on the list, or is a subdomain of one (`domainAllowed()`). `news.bbc.co.uk` passes for `bbc.co.uk`; `evilbbc.co.uk` does not.

   A Google News link points at `news.google.com`, which only forwards the reader. So for those, the door checks the outlet's own address instead: `publisher_url`, read from the item's `<source url="…">`.

   The door lives in `checker/` on purpose, so the rule "never loosen a checker rule" covers it too.

   *R2 changed this.* The episode now uses `admitFindings()`. It still drops a link that is not http(s), and it checks a short blocklist first. But a site that is not on the list is no longer dropped: it goes to the AI source judge, and is kept as "judged" or "unverified". `keepTrusted()` is still there as the strict door, and `UNLISTED_SOURCES=drop` brings that strict behaviour back.
2. **One list.** `vettedDomains()` in `episode.js` merges `trusted-domains.json`, every domain in `registry.json` (through `allDomains()`) and every topic shelf's domains. Today that is 49 domains.

   *R1 changed this.* `vettedDomains()` now also takes the 680 outlets in `sources/outlets.json`, so the door allows 695 domains. The door also turns away the parts of a listed site that its newsroom does not write (an outlet's `exclude`). The web search still asks only the 49 domains above, through `handCheckedDomains()`.
3. **The door is used everywhere.** In `runEpisode()`, each batch of findings goes through the door as it arrives: feeds, Google News, web search and official posts. Then all of them go through it once more, just before the writer. That last pass is the guarantee: a finding added later cannot skip it. Each refusal is logged with its reason, and `script_checks.untrusted_dropped` counts them.
4. **Google News** (`rss.js`):
   - `parseFeed()` reads three new things from each item: `<source url="…">` (the outlet's address), the `<source>` text (the outlet's name), and the date (`pubDate`, `updated` or `published`). The outlet name used to be cut from the headline after the last " - ", which broke on headlines that contain " - ".
   - `loadSearch()` keeps only items whose outlet is trusted. It tags them with the episode's language (Dutch items used to be tagged German). It gives up after 8 seconds (`AbortSignal.timeout`) instead of waiting as long as the server takes.
   - `decode()` now un-escapes first and strips tags second. Before, it stripped first, so `&lt;b&gt;` turned into `<b>` after the stripping and the tag stayed in the text.

   *R2 changed this: Google News keeps unlisted outlets too, listed ones first, and the judge decides about them.*
5. **Web search** (`searchWeb()` in `openai.js`) now sends:

   ```js
   tools: [{ type: 'web_search', filters: { allowed_domains: domains } }],
   include: ['web_search_call.action.sources'],
   reasoning: { effort: 'low' },
   text: { format: { type: 'json_schema', name: 'findings', strict: true, schema: SEARCH_SCHEMA } },
   ```

   The model types its own JSON, so its answer is not taken at its word. An article is kept only if its address is http(s), is on the list, and is one of the pages the search reports it used (when the search reports them). Each article now also gives its language.

   *R2 removed the filter. The request is now `tools: [{ type: 'web_search' }]`, and the search may look at the whole web. An article must still be http(s), not blocked, and one of the pages the search used. When the search reports no pages, only listed sites are kept. Then it goes through the door and the judge like any other finding.*
6. **No findings made from prose.** `articlesFromSearchText()` no longer turns a plain-sentence answer into a finding; it logs the text instead. `claimsFromQuotes()` refuses a quote that has no http(s) link.
7. **An honest disclosure.** The disclosure, `sources_checked` and the "nothing found" line now name the outlets the spoken lines actually used, not every outlet on the shelf. When no trusted outlet had anything, the listener hears that plainly: "I looked for this in the outlets I trust, and none of them had anything on it that I could verify. So I will not guess."
8. **Short names.** `topicAnchors()` used to drop every word shorter than 5 letters, so "NASA Mars news" had no subject at all. Now a short word counts when it is written with a capital letter and is not a grammar word. "US", "IT" and "WHO" are kept in capitals and matched that way, so "it" and "who" do not count. `mentions()` matches a short word only as a whole word, so "AI" does not match "said".

### Files

`checker/trust.js` (new), `checker/index.js`, `server/pipeline/registry.js` (re-exports `domainAllowed` from the checker), `server/pipeline/rss.js`, `server/pipeline/openai.js`, `server/pipeline/briefing.js`, `server/pipeline/episode.js`.

### Tests

17 new tests in `test/trust.test.js`:

- the door keeps a trusted finding and drops an untrusted one
- a `javascript:` link is dropped
- a Google News finding is checked by its outlet
- with no list, nothing passes
- the lists merge into one clean list
- the live list is the trust list plus the country and topic shelves
- a Google News item gives its outlet, its date and its own headline
- un-escape first, then strip
- Google News keeps only trusted outlets, and its request has a real timeout
- the search request carries `allowed_domains`, asks for its sources and uses low reasoning (read from the faked fetch)
- a web result on an untrusted domain, or one the search never returned, is dropped
- a prose answer makes no finding
- the disclosure names the outlets used
- "nothing trusted" is said plainly
- "NASA Mars news" counts its findings
- stopwords and look-alikes do not count
- a quote needs an http(s) link

*R2 changed several of these on purpose, because they expected an unlisted outlet to be dropped. An unlisted outlet is now kept and marked unverified. Where a test needs an outlet gone, its faked judge answers "block". The search test now checks that no `allowed_domains` is sent.*

Two existing tests changed on purpose, because they asserted the loose behaviour this fix closes:

- `test/regressions.test.js` asserted that a prose search answer is kept as a finding. Now it asserts that none is made.
- `test/episode.test.js` used the made-up outlet `example.com`, which is not on the list. It now uses a BBC address.

### Cost and time (estimates)

- No new model calls.
- The review expects the web search to run more often, because fewer Google News items survive. That costs about +1–2 cents and up to the 8-second search budget, but only on those episodes (review A1). When to search has not changed: the search runs when fewer than 4 findings are about the question.
- The 49 domains add a few hundred tokens to a search request: about 0.01 cent. *R2 removed them again.*
- Low reasoning should make the search a little cheaper and faster. This has not been measured.
- Google News can no longer hang. It stops after 8 seconds.

### Still open or risky

- **Official posts on X are dropped.** Their links are on `x.com`, which is not on any list. Add `x.com` to a list only if you decide that social posts are trusted. The gate would still require a line to say who posted it (`socialLineAttributes()`). *R4 brought them back.* A post from an X account in `sources/outlets.json` passes as listed. A post from any other account goes to the judge. `x.com` itself stays off the list. It is still off unless `SOCIAL_SOURCES=true` and `X_BEARER_TOKEN` are set.
- **Feeds whose links go through a tracker or a redirect** are dropped, unless the redirect host is `news.google.com`, because the link's host is not the outlet's. *Still true after R2: each shelf-feed item carries its outlet's home page, so such a link is dropped, not sent to the judge.*
- **Web-search quotes are still not compared with the page** (review A3). The door checks where a quote says it comes from, not that the page really says it. *R3 now reads the pages of the top findings, so the page text is at hand, but a quote is still not compared with it.*
- **The new search request has only been tested with a faked fetch.** If OpenAI rejects `filters`, `include` or the strict schema together with web search, `searchWeb()` throws. The error is logged ("web search failed") and the episode continues with the feed findings. *Since R2 the request has no `filters`. `include` and the strict schema are still there.*
- **At most 100 domains go into one search** (`MAX_SEARCH_DOMAINS`). Today there are 49. The list is sorted, so beyond 100 the cut would be alphabetical. Check OpenAI's current limit if the list grows. *R2 removed the domain filter, and this limit with it.*

---

## B3. Close the live gate's holes in code

### What was wrong

The gate on the live path (`reviewBriefingLine()` in `briefing.js`) checked numbers and quotation marks, loosely, and nothing else. Review section 3.5 lists six holes:

1. A line with no source could report news, as long as it named the topic ("SpaceX fired its chief engineer yesterday").
2. A finding line could contradict the article it links to.
3. A number from one finding could appear in a line that cites another (0.4% a month vs 2.6% a year).
4. German and Dutch decimals ("2,7") were skipped.
5. "59 billion" passed when the finding said "59 million".
6. Number words and years were not checked.

There were three more problems. A "finding" that cited nothing was still spoken. The same sentence could be said 20 times to fill the time. And an episode of only host talk still counted as an answer.

### What changed

1. **The gate is in `checker/` now** (`checker/briefing-gate.js`), next to the strict checker, and it reuses that checker's parts: `extractNumbers()` and `close()` from `numbers.js`, `monthsIn()` and `hasAdvice()` from `validate.js`. The old copy in `briefing.js` and `gate()` in `episode.js` are gone. `reviewBriefingScript(lines, options)` checks the whole script. It returns the lines to speak, and the lines it dropped with their reasons.
2. **Two kinds of line.**
   - A **sourced line** (finding, story, answer and the like) must cite at least one finding the writer was given. If it cites none, or only unknown ids, it is dropped.
   - **Host talk** (greeting, explanation, outlook, closer, transition and the like) cites nothing, so it may not report news.
3. **Numbers in a sourced line must be in the findings that line cites**, not just anywhere in the pile.
   - Numbers are compared by value after scale words, so "59 billion" (59,000,000,000) does not match "59 million".
   - Each finding is read in its own language, and the line in the episode's language. "2,7" is 2.7 in German and Dutch. In English it cannot be read, so it is refused. German "Billion" is an English trillion, and "Milliarde" is a billion.
   - Years count as numbers now. The day a finding was published counts as part of it, so "on 3 December" may be said when the feed gave that date.
   - Months, quotations (in "…", „…“, »…« and similar marks) and social posts stated as fact are also checked against the cited findings.
4. **Host talk may not report news.** A host line is dropped if it has any of these:
   - a digit, or a number word (three, drei, drie…)
   - a month
   - a quotation of two or more words
   - an event word (announced, launched, resigned, said, fired, …) that is about someone named, or that comes with a fresh-time word (today, yesterday…)

   Plain definitions ("A robotaxi is a car that drives paying passengers with no one at the wheel") and transitions stay. A host line may mention the length the listener chose.
5. **The episode** (`episode.js` and `fill.js`):
   - It speaks only what the gate let through, and logs every dropped line with its reason.
   - `hasAnswer` needs at least one sourced line. Host talk alone is not an answer: the listener hears that nothing could be verified.
   - When the script is too long for the time, `trimToMax()` removes host talk first (outlook lines before the rest), and facts only after that. It always keeps one fact.
   - A sentence of 4 or more words is said only once.
   - Host talk may be at most 40% of the words between the hello and the goodbye (`MAX_UNSOURCED_SHARE`). The review suggests starting there and tuning it by ear. Over the cap, host talk is removed from the end, outlook first.
   - If the facts run out, the episode is shorter and says so, as `docs/SOURCES.md` promises. It does not invent the rest.
   - `script_checks` gains `lines_dropped` and `unsourced_share`.
6. **Shared attack cases.** `checker/fixture.js` now holds `attackCases`, so the old checker test and the new gate test run the same attacks.

*The rework added one rule and one kind of evidence. R2: a line that cites an unverified outlet must name it, or it is dropped. R3: the key paragraphs of a finding's article count as that finding's evidence. The rule for numbers is the same; a finding whose page was read simply carries more text. No B3 rule was loosened.*

### Files

`checker/briefing-gate.js` (new), `checker/numbers.js`, `checker/validate.js`, `checker/fixture.js`, `checker/index.js`, `server/pipeline/briefing.js`, `server/pipeline/episode.js`, `server/pipeline/fill.js`, and `server/pipeline/openai.js` (the search schema asks for each page's language). There is also a new test helper, `test/support/episode.js`: it runs a whole episode on a faked network and records what the writer was sent.

### Tests

17 new tests in `test/briefing-gate.test.js`:

- the 3 attack cases that apply to the live path
- hole 1, in every host kind
- a finding with no claim_ids, or with unknown ones
- hole 3
- hole 4: German and Dutch decimals, each finding read in its own language
- hole 5, including German "Billion"
- the year half of hole 6: a year must come from the cited finding
- repeats
- the 40% cap
- host talk without numbers, dates or quotations
- quotations in all the usual marks
- the published date
- the order in which `trimToMax()` removes lines
- host talk alone is not an answer (a whole episode)
- a German episode reads "2,7 Prozent" (a whole episode)

Added to `test/holes.test.js`: the same holes, now also checked against the live gate.

Changed on purpose, because they asserted the loose behaviour this fix closes:

- `test/regressions.test.js`: a host line with an invented "Flight 11" used to be cut down and then spoken. Now the whole line is dropped, and the rest of the briefing stays.
- `test/regressions.test.js`: an unsourced "Tesla announced the robotaxi…" line used to pass because it named the topic. Now it is dropped.
- `test/scout.test.js`: 20 copies of one unsourced sentence used to fill three minutes. Now the sentence is said once, and the episode is shorter and says so.
- `test/adversarial.test.js`: its cases moved to `checker/fixture.js`. What it checks is unchanged.

### Cost and time (estimates)

None. The gate is code, not a model call, and it runs in milliseconds (review B3). Dropped lines are not voiced, so a script with dropped lines costs a little less to voice, and it is shorter.

### Still open or risky

- **Meaning is not checked yet** (review B4). The gate cannot catch these: rose vs fell, percent vs percentage points, the same number on another basis, a cause the source does not give, an estimate told as a fact, an intraday price told as the close, a dropped qualifier, and hole 2 (a line that contradicts its own link). `checker/fixture.js` marks those attack cases `live: null`.
- **Number words in a finding line are not compared** ("three" when the source says five). Host talk may not use number words at all.
- **The news detector for host talk is a word list.** It can miss news phrased without those words; "The launch is delayed" (passive, no time word) still passes. It can also drop a harmless line. In German every noun starts with a capital letter, so a German host line with an event word almost always counts as naming someone, and is dropped.
- **The 40% cap will shorten some episodes** until the writer learns the new shape (review B2). The B1 prompt already asks for about a third.

---

## B1. A briefing's worth of material

### What was wrong

The writer got at most 5 findings, whatever the length, often only headlines, and with no dates. Three minutes is 425–500 words, and ten minutes is 1,350–1,600, so most of the script was the model's own explanation.

The prompt was a checklist: "hello by name and welcome back to their daily morning briefing; …; where this topic is heading; what that means for competitors or the industry; what to look out for in the next few days". So every slot got filled, a first-time listener was welcomed back, and an evening listener heard "good morning".

### What changed

**Commit eda4f4e: the material.**

1. **More findings for longer episodes.** `findingsWanted()` gives about 10 for 3 minutes, 16 for 5 and 24 for 10 (before, 5 for all). The feed picker and the Google News search ask for that many.
2. **Dates.** Each finding keeps its date and language. `briefingMaterial()` sorts the findings newest first, with undated ones last. It marks findings older than 7 days (`FRESH_DAYS`) as `background`. The writer gets `published` as YYYY-MM-DD, plus today's date, so a word like "yesterday" comes from a fact.
3. **Story groups.** `storyKeys()` gives two findings the same `story_key` when they share at least two names or long words (6+ letters).
   - Words from the question and everyday news words do not count. Otherwise every finding about SpaceX would be one story.
   - Groups chain: if A matches B and B matches C, all three are one story.
   - The transcript's `story_id` is now the story key, so the page counts stories, not findings. `script_checks.stories` counts them too.
4. **Headline-only findings.** Google News items are marked `headline_only`, and the writer is told to say no more than the headline says.
5. **Room to finish.** The writer may now use up to 5,000 output tokens for 3 minutes, 6,200 for 5 and 9,400 for 10. The formula is `3000 + 4 × max words`, with 5,000 as the minimum. Before, a long script cut off at 5,000 tokens came back as broken JSON (review C4). The commit message wrongly says 5 minutes stays at 5,000; the next commit message corrects that.

**Commit 537b00b: the prompt.**

6. **The hello follows memory.** The "welcome back to their daily morning briefing" line is gone, and `memoryNote()` alone decides the hello.
   - Only an earlier briefing makes someone "returning".
   - A topic in their profile means they follow it, so the basics are kept short. It is no reason to say "welcome back". Before, a first-time listener who follows SpaceX was welcomed back.
7. **"Morning" only in the morning.**
   - The page sends the listener's local hour (`local_hour`, from the browser clock).
   - `requestFrom()` keeps it only when it is a whole number from 0 to 23.
   - `timeOfDayNote()` tells the writer whether it is morning, afternoon, evening or night. With no hour, there is no time-of-day greeting at all.
8. **Competitors only for Tide and Brook.** "What it means for competitors or the industry" is asked only of those two hosts (`talksIndustry()`).
9. **A lead story instead of a checklist.** The writer now:
   - leads with the most important, newest story, and lets it answer the question
   - then tells the connected stories (the same story_key means one story), saying how each links to the lead
   - says what comes next only when a finding says it
   - ends with a short goodbye
10. **The prompt matches the gate.**
    - It now states what the B3 gate enforces: a line that cites nothing carries no news, and host talk is about a third of the words. The old line "the outlook are your own words" invited lines the gate would drop.
    - "outlook" is no longer offered as a kind of line, and "transition" is.
    - When the findings are thin, it writes less rather than stretching.

### Files

`server/pipeline/briefing.js`, `server/pipeline/episode.js`, `server/pipeline/openai.js`, `server/pipeline/rss.js`, `server/jobs.js`, `web/parts/app.js`.

### Tests

12 new tests in `test/material.test.js`. Each reads the writer's request from the faked fetch:

- 10, 16 and 24 findings, by length
- the larger token limit for longer scripts
- dates are passed newest first, and old findings are marked background
- undated findings go last
- story keys, where the question's own words do not count
- the writer and the transcript both see the story groups
- Google News findings are marked headline_only
- no "welcome back" and no "daily morning briefing" for a first-time listener
- "morning" only in the morning
- the local hour is checked before it is used
- a profile topic with no history is not welcomed back
- competitors only for Tide and Brook

### Cost and time (estimates)

- The review's estimate is 1–2 thousand more input tokens for the writer: about +0.05 cent and +0.5–1 s.
- By length: one finding is about 50–150 tokens of the writer's input, and an episode gets more findings only when the feeds have them. So 3 minutes adds at most about 0.25–0.75 thousand tokens, 5 minutes 0.55–1.65 thousand, and 10 minutes 0.95–2.85 thousand. The new instructions add about 200 tokens. At $0.25 per million input tokens (review 4.1), that is about 0.01–0.08 cent.
- The higher output limit is a ceiling, not a charge: you pay only for what is written. A 10-minute script that used to break at 5,000 tokens can now finish. That costs up to about 0.9 cent more output for that episode (4,400 tokens at $2 per million), for an episode that used to fail.
- No new network calls. The extra findings come from feeds that are already loaded.
- If scripts now reach their length more often, the voice bill moves toward the review's full-length figure: 11–13 cents instead of 10–12 for 3 minutes (review 4.6). B3 pulls the other way.
- The optional context search (review B1, item 5) was not built, so its +1–2 cents does not apply.

### Still open or risky

- **No context search** (B1, item 5). Background lines still come from the model's own words, inside the gate's rules for host talk.
- **Old findings are kept, not dropped.** The review says to drop old items unless they are marked as background. With no context search, nothing else marks background, so every finding older than 7 days is marked background and kept. To drop them instead, filter them out in `briefingMaterial()`.
- **Web-search findings have no date.** This is on purpose: a date the model types would count as evidence in the gate. These findings sort after the dated ones.
- **Story groups come from word overlap.** Two different stories that share two names become one, and one story told in different words becomes two. A wrong group changes the order and the story count, but it cannot let a fact through, because every line is still checked against the findings it cites.
- **The web search still runs only when fewer than 4 findings are about the question** (`ENOUGH_FINDINGS`), and it still asks for about 4 articles. A 10-minute episode with 6 findings does not search for more. This avoids extra paid searches; revisit it with caching (review C1).
- **The local hour comes from the browser clock.** Only this Node server reads it; the n8n job path does not.
- **The prompt is longer and has had no listening test.** The review asks for Iris's design check together with B2.

---

## C4. One small fix in a file B1 changed

`srcLinks()` in `web/parts/app.js` escaped each source link but did not check its scheme. A `javascript:` link would have run code when clicked, and an empty one opened the page itself. Now a source is shown only when `webLink()` reads it as an http or https address. After A1 the server sends only trusted http(s) links, so this is a second lock on the same door.

- Files: `web/parts/app.js`.
- Tests: 3 new tests in `test/page-links.test.js`. `app.js` is pasted into the page when it is built, so a test cannot import it. Instead, the test lifts the helper functions out of the file and runs them in a `node:vm` sandbox.
- Cost and time: none.

Three other C4 items were already handled by the fixes above: the Google News outlet name comes from `<source>`, Dutch items are no longer tagged German, and the writer's 5,000-token limit is raised.

Not done, because they are outside these files or not small: ties in `matchTopicShelf()`, shelf keywords (A2 replaces them), `searchUrl()` always using the US edition of Google News for English, and `userIdFrom()` not checking the login token. Fix that last one before you deploy.

---

## All together, for a 3-minute English episode (estimates)

| Part | Before | After A1, B3 and B1 |
|---|---|---|
| Voice | 10–12 cents | 10–13 cents (fuller scripts, fewer invented lines) |
| Writer | ~0.5 cent | ~0.5–0.6 cent |
| Web search | 0, or 1–2 cents | 0, or 1–2 cents, somewhat more often (A1) |
| Door and gate | 0 | 0 |
| **Total** | **about 11–15 cents** | **about 11–16 cents** |

Time stays about the same. Add up to 8 seconds on episodes where the web search now runs (A1), and 0.5–1 s for the writer (B1). The door and the gate add milliseconds.

*After the rework (R1 to R4), estimates:*
- *The source judge adds 0–0.05 cent, and nothing when its verdicts are cached.*
- *The article text adds about 0.08 cent for the writer.*
- *The web search should run less often.*
- *So the total stays about 11–16 cents.*
- *With X turned on, a briefing that reads posts also uses up to about 13 cents of the X plan.*
- *Time: up to 4 s more on a usual episode, for the judge and the pages side by side, and at most 1.5 s more in the worst case.*

*[REWORK_WIDE_COVERAGE.md](REWORK_WIDE_COVERAGE.md) has the details.*

## Before the first live run

1. Watch the web search. Look in the log for "web search failed" (the API rejected the new request) and for "web search kept X of Y articles".
2. Watch for "the door turned away …". It names what was dropped and why: a blocked site, an outlet the judge blocked, or a forum or blog page on a listed site, which belongs in that outlet's `exclude`.
3. Watch for "dropped a … line". If many good host lines are dropped, the word lists in `checker/briefing-gate.js` need care. Do not loosen a rule to make an episode longer. Vet more outlets or improve the writer instead.
4. The local app loads `web/parts/app.js` through Vite, so it already has `local_hour` and the link fix. A production build needs `npm run build` (it writes `dist/`). The public GitHub Pages files (`index.html` and `web/site/index.html`, built with `npm run pages`) were not rebuilt on this branch. They use the n8n job path, which does not read `local_hour`. *The page's new "outlet not vetted" mark (R2) is in `web/parts` too, and is not in those files either.*
5. The rework adds its own things to watch: the source judge and its verdict file, the article reader, and X. See "Before the first live run" in [REWORK_WIDE_COVERAGE.md](REWORK_WIDE_COVERAGE.md).

## Not started, on purpose

A2 (topic profiles), A3 (reading the article page), B2 (a briefing-shaped writer: a plan, the radio structure, persona files and a strict schema), B4 (the support check), C1, and the rest of section C, apart from the small C4 items above.

Rework R1 built the vetted base that A2 asks for (`sources/outlets.json`, with beats, types and a lookup by beat). It did not build A2's topic profiles, the outlet picker or the cache. Rework R3 built the reading half of A3: the pages of the top findings are downloaded, with limits, and their text is pulled out. It did not build the other half: a web-search quote is still not compared with the page. Since the page text is now at hand, that check is the natural next step.
