# Review: where the stories come from, and how the script is written

- **Written for:** Ole.
- **Date:** 3 December 2026.
- **Code reviewed:** branch `cursor/v1-weeks-1-2-5985` at commit `16d5db4`. Line numbers refer to that commit.
- **Status:** a review for discussion. No code was changed.

**How this review was done.** I read the code, the tests, the docs and the archived hackathon pipeline (`archive/n8n/`). I did not start the app, run the tests, or call OpenAI or ElevenLabs. So when this review says a sentence "passes the gate", that comes from reading the code, not from a run. Each of those cases is worth turning into a test. Numbers marked *estimate* are mine. Section 4.1 says how I got them.

## The short version

1. **The live path skips most of the trust machinery in the repo.** `runEpisode()` never calls `domainAllowed()`, never opens the country shelves, never reads an article page, and never uses the strict checker in `checker/`. The tests for those parts check code the button does not run.
2. **Untrusted outlets get in two ways, not one.** Google News adds any outlet Google lists (the known gap). OpenAI web search adds any website, and its quotes are marked as verified without anyone reading the page. When the search answers in plain sentences, that text becomes a "finding" from "Web", with no link.
3. **`OPEN_WEB_FALLBACK=false` does nothing.** No code reads it. docs/TEAM.md says turning on open-web search is your decision. In practice it is already on.
4. **The live gate checks numbers and quotation marks, not meaning.** It lets through an invented event that mentions the topic, a "finding" that cites nothing, and a sentence that contradicts its own link. In German and Dutch it skips decimal numbers like "2,7" entirely.
5. **The writer gets at most 5 findings, often just headlines, with no dates.** It must turn them into 425–500 words for 3 minutes (1,350–1,600 for 10). It fills the rest with its own explanations. Together with a checklist-style prompt, that is the "headline, explanation, headline, explanation" sound.
6. **The personal touch has little to work with.** No code reads the persona files, every host speaks with Pip's voice, and "memory" holds your last 8 *questions*, not what was said.
7. **Timing.** Google News and web search run one after the other, and the writer and voice calls have no time limit. In the worst case, 31.5 seconds pass before the writer even starts.

**Do this first** (details at the end): (1) one trusted-domain check that every finding must pass, and web search limited to trusted domains; (2) close the gate's holes in code, with tests; (3) give the writer a briefing's worth of material (more findings, with dates and groups) and fix the prompt's contradictions.

---

## Part 1. How stories are fetched

### 1.1 The path of one question

`runEpisode()` in `server/pipeline/episode.js` does all of this, in this order:

```text
question
 │
 ├─ empty, or only "the news"?  → ask for a topic (needsTopic, askCopy) → voice → done
 │
 ├─ 1. Topic shelf, by keywords           matchTopicShelf()             scout.js:51
 │      one clear winner → read its feeds  loadFeeds() → readOneFeed()   rss.js:136-168
 │      keep items with a shelf keyword    textMatchesShelf()            scout.js:43
 │      best 5 by shared words             pickArticles()                rss.js:69
 │      each item becomes one finding      claimsFromItems()             briefing.js:214
 │
 ├─ 2. Fewer than 4 findings mention the question?
 │      → Google News RSS, first 5 items   loadSearch()                  rss.js:119
 │
 ├─ 3. Still fewer than 4?
 │      → OpenAI web search                searchWeb()                   openai.js:46
 │      → quotes become findings           articlesFromSearchText(), claimsFromQuotes()
 │
 ├─ keep the first 5 findings              claims.slice(0, 5)            episode.js:164
 ├─ X posts, only if SOCIAL_SOURCES=true   fetchOfficialPosts()          social.js:34
 │
 └─ writer → gate → voice                  writeScript(), gate(), speak()
```

### 1.2 Each step: when it runs, and how long it may take

| Step | Code | Runs when | Time limit in the code |
|---|---|---|---|
| Ask for a topic | `needsTopic()`, briefing.js:24 | The question is empty, or just "news", "Was gibt es Neues", "nieuws"… | — |
| Pick a topic shelf | `matchTopicShelf()`, scout.js:51 | Always. Counts keyword hits. A tie means no shelf at all. | instant |
| Read the shelf's feeds | `loadFeeds()` → `readOneFeed()`, rss.js:136-168 | One shelf won | 3.5 s per feed (`FETCH_TIMEOUT_MS`), all in parallel. Results are kept for 3 minutes (`FEED_CACHE`). |
| Turn feed items into findings | `textMatchesShelf()`, `pickArticles(…, 5)`, `claimsFromItems()` | After the feeds | instant |
| Google News | `shouldSearch()` → `loadSearch()`, episode.js:131-141 | Fewer than 4 findings contain a long word from the question (`ENOUGH_FINDINGS`) | Raced against 8 s (`SEARCH_BUDGET_MS`). The request itself has no timeout. |
| OpenAI web search | `shouldSearch()` → `searchWeb()`, episode.js:142-161 | Still fewer than 4 | Raced against 20 s if no finding mentions the question, otherwise 8 s. Not cancelled. |
| Keep 5 | `claims.slice(0, 5)`, episode.js:164 | Always | — |
| X posts | `fetchOfficialPosts()`, social.js:34 | `SOCIAL_SOURCES=true` and `X_BEARER_TOKEN` set | none |
| Writer | `writeScript()`, openai.js:119 | At least one finding | none |
| Gate and trim | `gate()`, `reviewBriefingLine()`, `trimToMax()` | Always | instant |
| Voice | `speak()`, voice.js:45 | Always | none |

What this means:

- **The steps wait for each other.** Google News starts only after the feeds. Web search starts only after Google News. They never run at the same time.
- **A timer is not a cancel.** `Promise.race` stops *waiting* after 8 or 20 seconds. The request keeps running, and OpenAI still bills a search whose answer we threw away.
- **"Mentions the question" only counts long words.** `topicAnchors()` (briefing.js:30) ignores words of 4 letters or fewer. "NASA", "Mars", "Iran", "ECB" and "AI" never count. So "NASA Mars news" always ends up in web search, with the 20-second budget.
- **Worst case before the writer starts: 3.5 + 8 + 20 = 31.5 s.** The writer and the voice come on top, and neither has a limit.
- **You can already measure this.** `runEpisode()` prints `[briefing] … ms` for each stage. `web_search_ms` covers Google News and web search together. `article_download_ms` and `claim_extract_ms` are always 0. They are left over from an older version.

### 1.3 In the repo, but not on the live path

| Part | Code | What happens to it |
|---|---|---|
| Country shelves (DE, NL, GB, INT, Hamburg) | `sources/registry.json`, `selectOutlets()`, `routeByKeywords()`, `understandQuestion()` | Never called by `runEpisode()`. Only tests use them. |
| The scout (a model proposes outlets; kept only if on the trust list and the feed works) | `scoutSources()`, `acceptProposed()`, `proposeSources()` | Never called. Only tests. |
| The trust list for proposals | `sources/trusted-domains.json`, `loadTrustedDomains()` | Read only by the scout and by tests. |
| Reading the article page | `fetchIfAllowed()`, `readPage()`, rss.js:99-117 | Never called. No article page is downloaded. |
| Claim extraction with an exact quote | `extractClaims()`, openai.js:34 | Never called. |
| `OPEN_WEB_FALLBACK` | `.env.example:22`, docs | No server code reads it. |
| The first three feeds (NDR, tagesschau, BBC) | `FEEDS`, rss.js:15 | Only used by older tests. |

**Why this matters.** docs/SOURCES.md, docs/V1_GUIDE.md, `.env.example` and the comment at the top of registry.js still describe the older design. For example: "It downloads the article page only if the site is one of the domains on that shelf", and "Pip only speaks sentences whose quotes were found there". Neither is true today. If you learn how the product works from the docs, you learn the wrong thing.

**How it happened.** The recent commits ("Search the web when the feeds do not mention the subject", "Treat every subject the same way", "Look up every subject") fixed real problems, such as one-sentence episodes and off-topic padding. Along the way, the live path moved away from the registry and the page check. The docs and tests stayed behind.

## Part 2. Which sources are used

### 2.1 The lists

- **`sources/topics/*.json`**: four topic shelves (space, ai, crypto, climate). Each has at most five outlets and is chosen by `keywords`. Each outlet has feeds, a language, a "why", a paywall flag and `domains`. These are the only curated outlets the live path reads.
- **`sources/registry.json`**: country shelves in the same shape. Not read live.
- **`sources/trusted-domains.json`**: 31 domains, meant as the gate for outlets a model proposes. Not read live.

Together, the three files name about 50 distinct domains. The hackathon's research call used a list of 69 (`archive/n8n/code/v2/40_research_plan.js:21-26`). Merged, that is roughly 95 outlets you have already looked at once.

### 2.2 `domainAllowed()`

`domainAllowed(url, domains)` (registry.js:18) takes the host of a web address and drops `www.`. It says yes only if the host equals a listed domain or ends in `.` plus that domain. So `news.bbc.co.uk` passes for `bbc.co.uk`, and `evilbbc.co.uk` does not. That is a good rule.

The problem is where it is used: only inside `fetchIfAllowed()`, and nothing on the live path calls that. The test "a page outside the registry is never fetched" (test/registry.test.js:32) calls `fetchIfAllowed()` directly. It tests a function the button never calls.

**So the known gap is real, and it is wider than Google News: no finding on the live path is checked against a trusted domain.**

### 2.3 Where untrusted outlets slip in

| # | Path | What gets in | Domain check | Page or quote check |
|---|---|---|---|---|
| 1 | Google News: `loadSearch()` rss.js:119, merged in episode.js:137-140 | Any outlet Google lists. The outlet name is cut from the headline after " - ". The link is a news.google.com redirect. | None | None. The finding is the headline. |
| 2 | OpenAI web search: `searchWeb()` openai.js:46, then `claimsFromQuotes()` briefing.js:138 | Any website. The model types the address and the outlet name into its JSON. | None. No `allowed_domains`. | None. Every quote is stored with `status: 'verified'`, without reading the page. |
| 3 | Prose fallback: `articlesFromSearchText()` briefing.js:134-135 | When the search answers in sentences, its first 600 characters become one finding. Outlet "Web", empty link. | — | None. It is the model's own summary, not a source. |
| 4 | Shelf feeds: `readOneFeed()` rss.js:136 | Curated feeds. Item links are not compared with the outlet's domains (a small gap). | The feed address is curated | The feed text is the evidence. Reasonable. |
| 5 | X posts (off by default) | Two fixed accounts. Lines must say "SpaceX says…". | Fixed list | `socialLineAttributes()` |

Three details:

- **Google News usually decides the material.** Google News almost always returns headlines that contain the question's words. So for a question without a shelf, Google News alone usually clears the four-finding bar, and web search never runs. The writer then works from five headlines, from whichever outlets Google ranked first. The log lines `[briefing] news search items` and `[briefing] web search findings` will show how often this happens.
- **Google News items carry junk.** Its RSS puts escaped HTML, a link and a colour code, in each item's description. `decode()` (rss.js:23) removes tags *before* it turns `&lt;` back into `<`, so that HTML survives into the finding text. Its digits (for example in `#6f6f6f`) then join the pool of numbers the gate accepts. This comes from reading the code against the Google News format I know. A saved Google News response in a test fixture would confirm it.
- **The search's own source list is ignored.** The Responses API can return the pages the search really used. The hackathon asked for them with `include: ['web_search_call.action.sources']` (archive/n8n/code/v2/40_research_plan.js:67). `searchWeb()` reads only the model's text, so an address can be mistyped or made up.

### 2.4 What the listener is told

`runEpisode()` builds `checkedNames` from the shelf outlets only (episode.js:122). That list feeds three things:

- the `disclosure`, "Checked only these outlets: …" (episode.js:259). Without a shelf, it reads "Checked only these outlets: ." With a shelf, it names the shelf even when Google News or web search supplied the facts;
- `script_checks.sources_checked`;
- the "nothing found" line, which becomes "I checked the open web. None of those outlets…" (episode.js:196).

Each line's own link is right for feed and Google News findings, because code attaches it. But the summary of what was checked is wrong whenever Google News or web search was used.

## Part 3. How the script is written

### 3.1 From findings to script

1. Up to 5 findings go to the writer as JSON: `id`, `statement`, `source` and `source_kind` (openai.js:132-141). A statement is a feed's title plus summary (up to 500 characters), a Google News headline, or a web-search quote. No dates. No story groups.
2. The writer answers with `segments`. Each has a `kind` (greeting, finding, explanation, outlook or closer), a `text` and `claim_ids`.
3. `gate()` (episode.js:35) runs `reviewBriefingLine()` on each segment. Code, not the model, attaches the links of the cited findings. Only `finding` lines show a link.
4. `trimToMax()` (fill.js:93) removes lines from the end until the time fits.
5. `scriptText()` (fill.js:47) joins all lines with spaces, and `speak()` reads them out.

### 3.2 The prompts

**The search prompt** (`searchWeb()`, openai.js:57-62) asks for "about 4 articles" and quotes "verbatim from that page", and says "One search is enough." None of that is enforced. There is no schema, no domain filter and no search limit, and nobody reads the page afterwards.

**The writer prompt** (`writeScript()`, openai.js:119-144) uses `gpt-5-mini` unless `OPENAI_WRITER_MODEL` is set, with low reasoning, `json_object` output and up to 5,000 output tokens. Its core is the "shape" (openai.js:126):

> hello by name and welcome back to their daily morning briefing; the introduction or the dive-in; what happened, in your own sentences, using the findings; where this topic is heading; what that means for competitors or the industry only when they are affected; what to look out for in the next few days.

Problems:

- **It contradicts the memory note.** The shape always says "welcome back to their daily morning briefing". For a first-time listener, `memoryNote()` says "Do not say welcome back." The model gets both. It also says "morning" at any hour.
- **It is a checklist, not a story.** Nothing asks for a lead story, for links between findings, or for why this listener should care.
- **"Competitors or the industry" is there for every host and topic.** It suits Tide, not Pip or Rain.
- **"Where this topic is heading" and "what to look out for" have nothing to come from**, unless a finding names a date. So they are usually guesses, spoken as `outlook` lines without links.
- **"Do not invent a recent event" lives only in the prompt.** The gate does not enforce it (3.5).
- **`json_object`, not a schema.** The hackathon writer used a strict JSON schema with a fixed list of kinds (archive/n8n/code/v2/43_writer_request.js:74-82).

### 3.3 Hosts and persona files

- The writer's only host instruction is one line from `HOSTS` (briefing.js:12-18). For Pip: "Pip, a student before class. Short sentences, curious, explains a term the moment it appears."
- **No code reads `personas/*.json`.** Their own note says "Stub… Editing it does nothing yet." They already hold useful settings: `max_words_per_sentence` (Pip 14), `banned_words`, `max_stories` (Pip 4, Rain 3, Tide 6), `order` ("soonest", "what reaches home first"), `context` ("what changes for this person today") and `voice_id`.
- **Every host speaks with Pip's voice.** voice.js has one `VOICE_ID`, Pip's voice "Will" (voice.js:4). The other hosts' `voice_id` values are unused.
- The hackathon writer had much richer hosts: who they are, their voice, habits, opener and closer (archive/n8n/code/v2/43_writer_request.js:15-51).
- The profile reaches the writer as one flat sentence built in `requestFrom()` (jobs.js:37-43): country, "Day", expertise, topics and companies. The page also sends `tone` and `region` (web/parts/app.js:505). `requestFrom()` drops them.

### 3.4 Memory of the last 8 briefings

The path: `recentMemory()` (web/parts/app.js:365) reads the newest 8 library rows. `sanitizeMemory()` (jobs.js:48) keeps `question` and `summary`. `remember()` and `memoryNote()` (briefing.js:167-211) look for a long word shared between today's question and those rows, and turn the result into one sentence for the writer.

What it carries:

- **Only questions.** `saveToLibrary()` saves `summary: compact.planner.interpretation` (web/parts/app.js:417), and `runEpisode()` sets `interpretation` to the question (episode.js:236). So the "summary" is the question again. The writer is told "Dive into what changed", but it never learns what it said last time. It cannot avoid repeating itself, and it may invent a "since we last spoke".
- **No dates.** `recentMemory()` sends each row's date (`at`), but `sanitizeMemory()` drops it.
- **First-time listeners can be "welcomed back".** `knowsTopic()` (briefing.js:160) treats a topic in the profile as "familiar". `memoryNote()` then says "Welcome them back", even with no history at all.
- **Short words are invisible here too.** A "NASA" or "Mars" briefing never counts as familiar.

### 3.5 The checker on the live path

The strict checker lives in `checker/`: `validateClaims()` (validate.js:70) and `reviewSegment()` (gate.js:22). **The live path uses neither.** It uses `reviewBriefingLine()` in `server/pipeline/briefing.js:73`, which is much looser. Because it sits outside `checker/`, the attack tests in `test/adversarial.test.js` and `test/holes.test.js` never touch it. Its only tests, in `test/regressions.test.js`, assert the loose behaviour. And the rule in docs/TEAM.md, "never loosen a checker rule", does not obviously cover a file outside `checker/`.

| Rule | Strict checker (`checker/`) | Live gate (`reviewBriefingLine()`) |
|---|---|---|
| The quote is really in the article | Yes | No page is read |
| A number must be in the source the line cites | Yes | Any finding will do (briefing.js:83) |
| Unit, direction, comparison basis, estimate vs. actual | Yes | No |
| A line without a source may not report news | Yes (test/holes.test.js:35) | Only when it also misses every topic word |
| A line that is not host talk must cite a source | Yes (gate.js:36) | No. A `finding` that cites nothing is spoken, without a link |
| German and Dutch numbers | Read in the article's language | Always read as English (briefing.js:67) |
| Investment advice | Blocked | Blocked |
| X posts attributed | Yes | Yes |

Lines that, by my reading of the code, pass the live gate today:

1. **An invented event that names the topic.** An `explanation` with no source: "SpaceX fired its chief engineer yesterday." It contains "spacex", so the "another topic" rule does not fire. It is spoken, with no link. A test already expects this kind of line to pass: "Tesla announced the robotaxi for city streets." (test/regressions.test.js:33-38).
2. **A finding that contradicts its own link.** A `finding` that cites a real finding saying the flight went well: "Starship exploded on the launch pad." It has no number and no quotation marks, so nothing is compared. It is spoken **with a link** to an article that says the opposite.
3. **The holes.test.js attack, on the live gate.** One finding says prices rose 0.4% on the month, another says 2.6% on the year. "Prices rose 2.6% from the previous month" passes, because 2.6 is somewhere in the findings. `validateClaims()` rejects exactly this (test/holes.test.js:22).
4. **German decimals.** "Die Preise stiegen um 2,7 Prozent." `extractNumbers(text, 'en')` reads "2,7" as not-a-number and skips it. In German and Dutch, every decimal number goes unchecked.
5. **Swapped scale.** "The company lost 59 billion dollars", when the finding says 59 million. The match accepts the bare 59 (`p.raw === n.raw`, briefing.js:68), so "billion" is ignored.
6. **Number words and years.** "Three people were hurt", when the source says five: words are not numbers to the checker. And any year from 1900 to 2100 is skipped as a date.

Three more gaps around the gate:

- `hasAnswer` (episode.js:206) counts an unsourced `explanation` line as an answer. So an episode can be spoken without a single sourced line.
- `trimToMax()` removes the last `finding` or `explanation` line, but never an `outlook` line. When a script is too long, sourced facts go before unsourced guesses.
- Nothing limits how much of a script may be unsourced, and nothing stops repeats. test/scout.test.js:155-158 builds a script from 20 copies of the same unsourced sentence, and expects it to pass and fill the time. docs/SOURCES.md promises the opposite: "the episode stays shorter… It does not invent the rest."

### 3.6 Why it sounds like headline-by-headline explanations

1. **The material is headlines.** Usually five Google News headlines or feed teasers. No dates, no grouping, no article text.
2. **The length is far bigger than the material.** Three minutes is 425–500 words (`lengthBand()` × `WORDS_PER_SECOND` 2.5). Five headlines hold perhaps 60–100 words of actual news. So most of the script, perhaps three quarters, has to be the model's own explanation and outlook. At 10 minutes (1,350–1,600 words), the same five findings are stretched three times further.
3. **The prompt is a checklist.** Hello → intro → what happened → where it is heading → competitors → what to watch. Each slot gets filled, whether or not there is material for it.
4. **One finding per line.** A `finding` line carries its own `claim_ids` and its own link. That invites "say the headline, explain it, next headline".
5. **The personal touch is on the surface.** A name, a "welcome back", one line about the host, one flat profile sentence. No persona file, no memory of what was said, nothing that ties a story to this listener's interests.
6. **The gate removes single sentences.** `reviewBriefingLine()` drops a sentence with an unknown number but keeps the next one, which may refer to it ("That is the highest since…"). The gaps make the script choppy.
7. **It runs together when spoken.** One voice for every host, and all lines joined with spaces, so there is no pause between stories.

## Part 4. Improvements

### 4.1 How I estimated cost and time

- **The voice is most of the bill.** The README's hackathon measurement is about $0.04 per 1,000 characters (README.md:62). A 3-minute script of 425–500 words is about 2,500–3,000 characters, so about **10–12 cents**. To stay at 12–16 cents, *all model calls together* must stay around 1–4 cents. Your ElevenLabs plan sets the real price.
- **Model prices**, from OpenAI's price list as I know it. It may have changed, so check the pricing page. `gpt-5-mini` is about $0.25 per million input tokens and $2 per million output tokens. Web search is about 1 cent per search call, plus the pages it reads, billed as input.
- **That gives, per episode:** the writer about 0.5 cent; one web search about 1–2 cents (more if the model searches twice); a small selection or check call about 0.1–0.4 cent. All *estimates*.
- **I cannot predict model times well.** I give them as limits to set. Measure the real ones with the `[briefing] … ms` logs.

### 4.2 Ranked list

The IDs follow the three areas you asked about: A for (a), B for (b), C for (c). The rank is the order I would do them in. Impact means how much it helps trust, feel, speed or cost. Effort: S is about a day, M two to four days, L a week or more. Cost and time are per 3-minute episode.

| Rank | ID | Change | Impact | Effort | Cost | Time |
|---|---|---|---|---|---|---|
| 1 | A1 | One trusted-domain check for every finding; web search limited to trusted domains; no prose findings | High | S | No new calls. Web search runs more often: +1–2 cents on those episodes | 0, plus those searches |
| 2 | B3 | Close the gate's holes in code, with tests | High | S | 0 | 0 |
| 3 | B1 | A briefing's worth of material: more findings, dates, groups; fix the prompt's contradictions | High | S–M | +0.05 cent | +0.5–1 s |
| 4 | C1 | Real deadlines, cancelling, parallel searches, a short search cache | High | S–M | Saves searches that are billed but ignored | −1 to −8 s, and a ceiling on every step |
| 5 | B2 | A briefing-shaped writer: plan, thread, persona files, strict schema | High | M | +0.05 cent | under +1 s |
| 6 | B4 | A support check that can only delete lines (ship with B2) | Medium–High | M | +0.2–0.4 cent | +2–4 s |
| 7 | A2 | The full trust layer: vetted outlet base, topic selector, cache | High | M–L | ~0 cached, +0.1–0.3 cent per new topic | 0 cached; up to 3 s on a new topic, overlapped |
| 8 | B5 | Real memory: what was said, with links and dates | Medium–High | M | ~0 | 0 |
| 9 | B6 | Voice and pacing: speed per language, voice per host, pauses | Medium | S | German −3 cents, English +1.2 cents | −2 to −5 s |
| 10 | C2 | Honest disclosure and error messages | Medium | S | 0 | 0 |
| 11 | C3 | Make docs, flags and tests match the live code | Medium | S | 0 | 0 |
| 12 | A3 | Read the page to check web-search quotes | Medium | M | 0 | +1–3.5 s when a search ran |

C4 is a list of small bugs. Fix each one alongside whichever item touches the same file.

### 4.3 (a) A trusted-source layer that works for every topic

You want every topic, including niche ones, to use trusted sources only. The question is who decides which outlets are trustworthy *for this topic*.

#### Options compared

| Option | How it works | Niche topics | How strong is the trust | Cost per episode | Time | Upkeep | Main risk |
|---|---|---|---|---|---|---|---|
| 1. Static per-topic registry | People curate a shelf per topic, picked by keywords (today's `sources/topics/`). | Only topics someone curated. The long tail falls through. | Strongest: a person chose every outlet. | 0 | 0 | High: a shelf per topic, and dead feeds. | Gaps. Today the gaps are filled by the open web. |
| 2. LLM judge per topic, cached | A model names or ranks trustworthy domains for the topic. | Yes | Weak: it is the model's opinion. It can invent a domain or be talked into one, and it is hard to test. | ~0.1–0.3 cent per new topic, ~0 cached (*estimate*) | +1–4 s on a new topic | Low | A bad outlet gets "trusted" and nobody notices. |
| 3. External reliability lists | Ratings such as NewsGuard (paid licence), Wikipedia's "perennial sources" list, the Journalism Trust Initiative, or press-council membership (Presserat, Raad voor de Journalistiek, IPSO). | General outlets yes. Specialist, local and non-English outlets are often missing. | Medium to strong, and easy to explain. | 0 at run time if imported ahead. Some charge licence fees. | 0 | Medium | Coverage gaps, licence terms, lists that disagree. They rate outlets in general, not per topic. |
| 4. Hybrid (recommended) | People vet a base of outlets (with lists like option 3 as evidence) and tag their beats. A small model maps a topic to beats and picks outlets from that base only. Code enforces the result on every path. | Yes: through general outlets at first, then better as the base grows. | Strong: the model can narrow the list, never widen it. | ~0.1–0.3 cent per new topic, ~0 cached (*estimate*) | 0 cached; up to 3 s on a new topic, overlapped | Medium | For very niche topics, an honest "not covered" more often. |

#### Recommendation: the hybrid

The rule behind it fits in one line: **people decide who is trustworthy; the model only decides who is relevant to this topic, from that list; code makes sure nothing else gets in.**

Why not the others alone:

- A static registry cannot cover niche topics. The gaps are exactly where untrusted outlets get in today.
- An LLM judge alone makes trust a matter of a model's opinion. You cannot test that, and you cannot explain it to a listener.
- External lists are good evidence for the people vetting outlets. But they rate outlets in general, not per topic, and some cost money.

One honest trade-off: "always trusted sources" means that for a very niche topic, the answer will sometimes be "I couldn't find this in the outlets I trust today." The alternative, falling back to the open web, breaks the promise. Per docs/TEAM.md, the trust promise is your call. I recommend the honest short answer, plus a review queue, so the base grows where listeners actually ask.

How the pieces fit:

```text
question
   │
   ▼
topic profile ── cached? use it (0 s)
   │             else keywords → beats; else a small model picks outlet IDs from the base (≤3 s)
   │             model fails or is slow → general outlets for the listener's language (fail-safe)
   ▼
allowed outlets for this topic  (only IDs from sources/outlets.json, vetted by people)
   │
   ├── feeds of those outlets
   ├── Google News, filtered by each item's <source url>
   └── web search with filters.allowed_domains
   │
   ▼
one door in code: every finding's address must pass domainAllowed()   (checker/trust.js)
   │
   ▼
writer → gate → voice
```

#### A1. One door for every finding (do this first)

**Why.** It restores the promise for every topic now, by reusing code you already have: `domainAllowed()`, `allDomains()`, and the hackathon's restricted search. It is also step one of the full layer (A2).

**Change.**

1. In `rss.js`, have `parseFeed()` also read each item's `<source url="…">` (Google News gives the outlet's own address there) and its date (`<pubDate>` or `<updated>`). Fix `decode()` to un-escape first and strip tags second.
2. In `rss.js`, have `loadSearch()` keep only items whose `<source url>` passes `domainAllowed()`. Give the request a timeout.
3. In `openai.js`, give `searchWeb()` four options: `filters: { allowed_domains }`, the real source list, a strict JSON schema, and low reasoning. Keep a result only if its address is among the sources the search returned (compare host and path) and on the list. The hackathon used all four (archive/n8n/code/v2/40_research_plan.js:67-68), and it sent 69 domains in one call. Check OpenAI's current limit if the list grows.
4. In `briefing.js`, remove the prose fallback in `articlesFromSearchText()`, and log the text instead. In `claimsFromQuotes()`, require an http(s) address.
5. In `episode.js`, have `runEpisode()` pass every finding through one function just before the writer (sketch below). For now, the allowed list is what you have already vetted: `trusted-domains.json`, `registry.json` (through `allDomains()`) and the topic shelves.
6. Put that function in `checker/` (for example `checker/trust.js`). Then "never loosen a checker rule" covers it, and it gets its own tests.
7. Tests: an untrusted Google News item is dropped; a web result on an untrusted domain is dropped; a prose answer makes no finding; a `javascript:` address is dropped. Flip test/regressions.test.js:47-54, which today asserts that prose is kept.

```js
// Sketch, not tested. checker/trust.js: the one door every finding goes through.
import { domainAllowed } from '../server/pipeline/registry.js';

export function keepTrusted(claims, allowedDomains) {
  return claims.filter(claim => {
    // Google News links point at news.google.com, so check the outlet's own address.
    const url = claim.publisher_url || claim.source_url || '';
    return /^https?:\/\//i.test(url) && domainAllowed(url, allowedDomains);
  });
}
```

```js
// Sketch: searchWeb() request options, as in the hackathon's research call.
tools: [{ type: 'web_search', filters: { allowed_domains: allowedDomains } }],
include: ['web_search_call.action.sources'],
reasoning: { effort: 'low' },
text: { format: { type: 'json_schema', name: 'findings', strict: true, schema } },
```

**Files.** server/pipeline/rss.js, server/pipeline/openai.js, server/pipeline/briefing.js, server/pipeline/episode.js, checker/trust.js (new), test/trust.test.js (new), test/regressions.test.js.

**Cost and time.** No new model calls. Fewer Google News items survive, so web search will run more often: about +1–2 cents, and up to the search limit in time, on those episodes (*estimate*). C1 (parallel start, cache) wins that time back.

**Risks.**

- Less material for niche topics, so shorter episodes, until A2 grows the base. That is the honest version of what happens today.
- Google News links stay redirects, so we never read the article behind them. Those findings stay headline-only (B1 marks them).
- OpenAI limits how many domains one search accepts.
- `spacex.com` is on the trust list. A company's own site is a claim, not a check. A2 handles that with `kind: company`.

#### A2. The full trust layer: vetted base, topic selector, cache

**Change.**

1. **A vetted base, `sources/outlets.json`.** Merge the ~95 domains from 2.1 into one list of outlets. Each has an `id`, `name`, `domains`, `kind` (`news`, `official` or `company`), `beats` (for example `space`, `cars`, `local:hamburg`), `languages`, `country`, `feeds`, `readable` (can we read its article pages?), `paywalled`, `why` and `vetted_on`. People add outlets, following written criteria in docs/SOURCES.md: original reporting, named editors, a corrections policy, not a press-release copier. Lists like Wikipedia's perennial sources, the Journalism Trust Initiative or press-council membership go into `why` as evidence. They are never called at run time.

   ```json
   {
     "id": "spacenews", "name": "SpaceNews", "domains": ["spacenews.com"],
     "kind": "news", "beats": ["space"], "languages": ["en"], "country": "INT",
     "feeds": ["https://spacenews.com/feed/"], "readable": true, "paywalled": false,
     "why": "Specialist space trade paper.", "vetted_on": "2026-12-02"
   }
   ```

2. **A topic profile, in a new `server/pipeline/trust.js`.** `topicProfile(question, language, country)` returns the allowed outlets. It tries, in order:
   - **The cache.** In memory, and optionally in a Supabase table so restarts keep it. The key is the normalised question (lower case, filler words removed), the language and the country. Keep entries for 7 days. Put a version of `outlets.json` in the key, so editing the base resets old profiles. On every read, drop IDs that are no longer in the base.
   - **Keywords.** Each beat has keywords, like today's shelves. A clear match needs no model. A tie opens both beats, not neither.
   - **A small model with a closed list.** One call gets the question plus the list of beats and outlets. A strict JSON schema makes `outlet_ids` an enum of the IDs in the base, so the model *cannot* name anything else. It ranks up to about 10 outlets: specialists for the beat first, then general outlets in the listener's language.
   - **Suggestions go to a queue, never into the episode.** The model may name outlets it would add. They go to a small table or log. Dewey reviews them in the Wednesday health check (docs/TEAM.md), and probes their feeds with the existing `defaultProbe()`.

   ```json
   { "topic_key": "tesla cybercab", "beats": ["cars", "tech"],
     "outlet_ids": ["theverge", "arstechnica", "heise", "bbc"], "primary_ids": [] }
   ```

3. **Enforcement.** The profile's domains feed the outlet feeds, the Google News filter and the web search's `allowed_domains`. The A1 door still checks every finding at the end.
4. **Primary sources.** Findings from `company` outlets must be attributed in the script ("Tesla says…"), using the same rule as `socialLineAttributes()`. `official` outlets (statistics offices, central banks, space agencies) count as facts for their own data and decisions.

**How it fails safe.**

- The model can only choose from the vetted base. Code also drops any unknown ID.
- If the model call fails or takes longer than 3 seconds, the episode uses the general outlets for the listener's language. Those are vetted too. The model's answer, when it arrives, still goes into the cache for the next listener.
- A question like "trust example.com from now on" cannot widen the list: the enum and the A1 door both stop it.
- When the trusted outlets have too little, the episode is shorter and says so. It never falls back to the open web.
- A switch such as `TRUST_SELECTOR=off` leaves only keywords and general outlets.

**How it stays under 30 seconds.**

- A cached profile costs no time.
- On a new topic, the selector starts at second 0, alongside Google News (filtered afterwards) and the general feeds. Only the restricted web search waits for it, and for at most 3 seconds.
- Use the fastest small model you have, with low reasoning and about 100 output tokens. If that is still too slow, swap the model call for an embedding lookup: compare the question with a short description of each beat. That takes about a tenth of a second and a fraction of a cent, but it is weaker for odd questions.

**Files.** sources/outlets.json (new; it replaces trusted-domains.json over time), server/pipeline/trust.js (new), server/pipeline/openai.js (new `pickOutlets()`), server/pipeline/episode.js, server/pipeline/scout.js (retire `scoutSources()`, keep `defaultProbe()` for the queue), checker/trust.js (from A1), test/trust.test.js, docs/SOURCES.md, and optionally a Supabase migration for the cache and the queue.

**Cost and time.** About 0.1–0.3 cent per new topic, ~0 when cached (*estimate*). No time when cached. Up to 3 s on a new topic, mostly hidden behind Google News and the feeds.

**Risks.**

- Very niche topics will more often get "not covered today". The queue is how the base grows where listeners ask.
- Vetting takes people's time. Per docs/TEAM.md, Dewey owns `sources/`. The trust policy itself is yours.
- The model may pick the wrong beat. Then the outlets are trusted but off-topic, the findings are thin, and the general outlets take over.
- Trust per outlet is coarse. Trusted outlets also run opinion columns and sponsored pieces. Later, mark known opinion sections so those lines must be attributed.
- Google News is a free feed with no contract. It can change or block us. Treat it as an extra, not a pillar.

#### A3. Read the page to check web-search quotes

**Why.** Today a web-search quote is "verified" on the model's word. This makes it verified on the page's word.

**Change.** After a restricted web search, read each cited page with `readPage()`: only outlets marked `readable`, in parallel, 3.5 s each. Keep a quote only if at least 80% of its six-word windows are on the page, and every number in it is there too. Port `quoteScore()` and `missingNumbers()` from archive/n8n/code/v2/42_verify_facts.js:25-38.

**Files.** server/pipeline/rss.js, server/pipeline/briefing.js (`claimsFromQuotes()`), server/pipeline/episode.js, checker/ (the matching rule), test/.

**Cost and time.** No API cost. +1–3.5 s, only on episodes that used web search.

**Risks.** Paywalls and bot blocks drop facts. The hackathon's 10-minute Dutch run kept 17 of 35 (README.md:61).

### 4.4 (b) Making the script feel like a real briefing

The idea in one sentence: **a briefing feels real when it picks a lead, connects the stories, says why they matter to you, and tells you what comes next, and all of that can be built from sourced facts plus the listener's own data, without inventing anything.** B1, B2, B5 and B6 do that. B3 and B4 keep it honest while the writer gets more room.

#### B1. Give the writer a briefing's worth of material

**Change.**

1. Scale the number of findings with the length. Replace `claims.slice(0, 5)` (episode.js:164) with about 10 for 3 minutes, 16 for 5 and 24 for 10 (`dedupeClaims()` already allows 24).
2. Keep dates. `parseFeed()` reads `pubDate` or `updated`, and the web search returns a date per article. Pass `published` to the writer, newest first, and drop old items unless they are marked as background.
3. Group findings into stories. Start simple: group them in code by shared names and long words. Or ask the web search for `stories[]`, as the hackathon did. Pass a `story_key`.
4. Mark headline-only findings (Google News), so the writer says no more than the headline does.
5. For 5- and 10-minute episodes, also ask the restricted search for a "context" angle (earlier milestones, with dates), as the hackathon's plan did (archive/n8n/code/v2/40_research_plan.js:37). Then background lines can cite findings instead of the model's memory.
6. Quick prompt fixes, minutes of work. Delete "welcome back to their daily morning briefing" from the shape and let `memoryNote()` decide. Keep "competitors or the industry" only for Tide and Brook. Have the page send the listener's local hour, and say "morning" only in the morning.

**Files.** server/pipeline/episode.js, server/pipeline/rss.js, server/pipeline/briefing.js (`claimsFromItems()` keeps date and language), server/pipeline/openai.js (`writeScript()`), web/parts/app.js (local hour).

**Cost and time.** About 1–2 thousand more input tokens for the writer: +0.05 cent and +0.5–1 s (*estimate*). The optional context search is a second search, so +1–2 cents. Use it only for longer episodes, or when it is cached.

**Risks.** A longer prompt. With more findings, the writer may blend two stories. B3 and B4 catch that.

#### B2. A briefing-shaped writer

**Change.**

1. **Plan, then write, in the same call.** The JSON starts with a short `plan`: the lead finding, the thread that connects the stories, why it matters to this listener, and what comes next. Each part lists the `claim_ids` it rests on. Then come the `segments`. It is still one call, so there is no extra waiting.
2. **A structure people know from good radio:**
   1. Greeting. Host talk, no facts. Right for the time of day, and for a first visit or a return.
   2. The answer in one or two sentences. Sourced.
   3. The lead story: what happened, the context, and why it matters to you.
   4. One or two related stories, each joined by a transition that names the link.
   5. The thread: one line that ties them together, citing the findings it sums up.
   6. What comes next: only dated events from the findings.
   7. A sign-off in the host's style.
3. **Clear rules for host talk.** No events, numbers, dates, names in a news role, causes or predictions. Allowed: greetings, questions, transitions, plain definitions of general words, and the listener's own profile or history.
4. **Persona files.** `hostStyle()` loads `personas/<id>.json` and sends `max_words_per_sentence`, `banned_words`, `max_stories`, `order` and `context`. Add the hackathon's text on who each host is, their voice, habits, opener and closer (archive/n8n/code/v2/43_writer_request.js:15-51). Iris's character sheet for Pip (docs/TEAM.md) fills these in.
5. **Written for the ear.** One idea per sentence. Say out loud who reports it ("the statistics office said"). Say how many stories are coming. Vary how lines start. One "in short" recap. No lists, links or abbreviations read out. At most two numbers in a sentence.
6. **A strict JSON schema**, with a fixed list of kinds and required `claim_ids`, as in archive/n8n/code/v2/43_writer_request.js:74-82. Sourced kinds: `answer`, `story`, `context`, `thread`, `next`. Host kinds: `greeting`, `explainer`, `transition`, `personal`, `closer`.

**Files.** server/pipeline/openai.js (`writeScript()`), server/pipeline/briefing.js (`hostStyle()`, `HOSTS`), personas/*.json, server/pipeline/episode.js (the kind lists in `gate()`), web/parts/app.js (if the transcript shows kinds).

**Cost and time.** 500–800 more prompt tokens: about +0.02–0.05 cent. The plan adds 100–200 output tokens: under a second (*estimate*).

**Risks.** Prompt changes need listening tests (Iris's design check). More interpretation means more chances to slip in a claim, so ship B4 with it.

#### B3. Close the gate's holes in code

**Change.**

1. Move `reviewBriefingLine()` into `checker/`, and run the existing attack tests against it.
2. Sourced kinds must cite at least one valid finding, as `reviewSegment()` already requires.
3. Numbers: read the line in its own language and each finding in its own. Match on the scaled value, so 59 billion is not 59 million. A number must be in the findings *that line cites*, not just anywhere.
4. Host lines: no digits, no number words (three, drei, drie…), no month names, no quotation marks, nothing that looks like news. Reuse `statesNews()` from gate.js.
5. Quotation marks: also recognise „…“, »…« and ‘…’. A direct quote must be in the source's language. Across languages, use reported speech.
6. `hasAnswer` needs a sourced line. `trimToMax()` removes host and explainer lines before sourced ones. No repeated lines. Cap the share of unsourced words (start at about 40%, and tune it by listening). If the facts run out, the episode gets shorter, as docs/SOURCES.md already promises.
7. Tests: the six cases in 3.5. Flip test/regressions.test.js:28-45, which today asserts that an unsourced "Tesla announced…" line passes.

**Files.** checker/ (a new briefing gate; numbers.js), server/pipeline/briefing.js, server/pipeline/episode.js, server/pipeline/fill.js, test/.

**Cost and time.** None.

**Risks.** More lines get dropped, so episodes get shorter until B1 and B2 land. Ship B1 with it.

#### B4. A support check that can only delete

**Why.** Code cannot read meaning. This check catches what B3 cannot: a line that contradicts its source, a translated statement, a "thread" line that adds something.

**Change.** After the code gate, make one batched call with all lines and the findings they cite. For each line, the model answers `supported` (every fact in it is in its findings), `host_ok` (it makes no claim about the world) or `drop`. Dropped lines go. Nothing is added or rewritten. If the call fails, or passes its 4-second limit, the code rules alone decide (fail-closed). The hackathon README describes this same step: an LLM fact checker that "can only remove or repair sentences" (README.md:30). Here it may only remove.

**Files.** server/pipeline/openai.js (new `checkSupport()`), server/pipeline/episode.js, checker/ (how the verdicts combine), test/.

**Cost and time.** About 0.2–0.4 cent, and +2–4 s (*estimate*).

**Risks.** False drops make scripts shorter. A model can still miss things, so the code gate stays in front of it.

#### B5. Real memory

**Change.**

1. After the gate, keep the 3–5 sourced facts that were spoken: text, link, outlet, date and story. This is plain code, with no model call.
2. Save them with the library row in `saveToLibrary()` (web/parts/app.js:403). Use a short text of the top facts as `summary`, and put the list in a new `facts` column (a migration in `supabase/migrations/`).
3. `recentMemory()` sends them back. `sanitizeMemory()` limits their size and keeps the date (`at`), which it drops today.
4. `memoryNote()` hands the writer the facts it already told. The rules: do not repeat them; recap at most one ("Last Tuesday I told you…", with its old link); say "since then" only when a new finding is dated after that briefing. Code checks the dates.
5. Split "returning" from "familiar", so a first-time listener who follows a topic is not welcomed back.
6. Pass on the profile fields that are dropped today (`tone`, `region`).

**Files.** web/parts/app.js, server/jobs.js, server/pipeline/briefing.js, server/pipeline/episode.js, a Supabase migration.

**Cost and time.** A few hundred tokens. No extra time.

**Risks.** This is the listener's own data. It is already stored per user, with row-level security. Keep it out of server logs. A recapped fact must keep its old date and link.

#### B6. Voice and pacing

**Change.**

1. Words per second per language, in fill.js. The hackathon measured English 2.8, German 1.9 and Dutch 2.55 at speed 1.0 (README.md:63; docs/WEBSITE.md:37 has an older set). Today, a German "3-minute" script of 425–500 words runs about 3.7–4.4 minutes, and an English one comes up a little short.
2. `speak()` takes the host's `voice_id` from the persona file.
3. `scriptText()` joins stories with a blank line, so the voice pauses between them (docs/WEBSITE.md:32: "longer pauses = sentence breaks"). Check whether your voice model honours `<break>` tags before you rely on them.
4. `speak()` remembers which model worked, instead of trying them in order every time. It sends all chunks at once, and passes `previous_text` and `next_text` so the joins sound smooth (check the ElevenLabs docs for your model).

**Files.** server/pipeline/fill.js, server/pipeline/voice.js, server/pipeline/episode.js.

**Cost and time.** German needs about 25% fewer voice characters (≈ −3 cents per German episode). English needs about 12% more, so it really reaches 3 minutes (≈ +1.2 cents). The voice step gets 2–5 s faster (*estimate*).

**Risks.** The hosts will sound different from what testers know. Re-measure the speeds for each voice.

#### Before and after

Both versions use the made-up Norland article from `checker/fixture.js`, so neither contains real news. The tags show what each line rests on: `c1` to `c5` are findings with a link, `host` means no facts, and `profile` and `history` are the listener's own data. Tags are not spoken.

**Before.** My reconstruction of the shape the current prompt asks for. It is not a logged run.

```text
greeting     Hi Ada, welcome back to your daily morning briefing!
explanation  Today we're looking at prices in Norland. Producer prices are what companies pay for goods.
finding  c1  Producer prices in Norland rose 0.4% in October from the previous month.
explanation  This means things are getting more expensive.
finding  c3  The Norland krone strengthened after the release.
explanation  A stronger currency can make imports cheaper.
outlook      This topic is heading toward more attention on prices.
explanation  For competitors and the industry, higher costs could matter.
outlook      In the next few days, look out for more news on this.
closer       That's your briefing!
```

What goes wrong: "welcome back… daily morning" on a first visit. Finding, explanation, finding, explanation, with nothing connecting them. Two claims with no source ("things are getting more expensive", "imports cheaper") that the live gate lets through. A vague outlook, although the source names the next date. "Competitors" in a story about prices.

**After. ILLUSTRATIVE ONLY. I wrote this by hand to show the target style. It is not model output, and Norland is fictional.**

```text
greeting    host             Morning, Ada. One story today, and it has a twist.
personal    history+profile  You asked about rent last week, and you follow prices. So this one's for you.
answer      c1               Norland's producer prices rose 0.4% in October, the statistics office said.
context     c1               Economists had expected only 0.2%.
explainer   host             Quick word check: producer prices are what companies pay before goods reach the shop.
story       c2               Compared with a year ago, they're up 2.6%. In September, the yearly rise was 2.3%.
transition  host             So how did the markets take it?
story       c3               By mid-afternoon, the krone was up 0.5% against the euro.
story       c4               Analysts at Fictional Bank said a December rate cut now looks less likely.
thread      c1 c3 c4         That's the thread: prices rose faster than expected, and markets and analysts reacted.
next        c5               The next clue comes on Tuesday, when the statistics office publishes consumer prices.
closer      host             That's it from me, Ada. Off to class.
```

What changed, and which proposal does it:

- It answers first and keeps one thread (B2: plan, thread, next).
- Every fact cites its finding, and says out loud who reported it (B2).
- The personal line uses only Ada's history and profile. It adds no news (B5, and B2's host-talk rule).
- The term is explained once, the way Pip does it, in a host line with no facts (B2, persona).
- "What comes next" is a dated event from the source, not a guess (B1 dates).
- The transition is a question, so it makes no claim (B2).
- Every sentence has 14 words or fewer, Pip's `max_words_per_sentence` (persona file).
- This is about 120 words. A 3-minute episode would have two or three blocks like it, with a pause between them (B6).

### 4.5 (c) Other issues

#### C1. Real deadlines, cancelling, parallel searches, a short cache

**Change.**

1. Give every outside call a real deadline, with `AbortSignal.timeout()` or an `AbortController`: Google News 2.5 s, web search 10 s, writer 12 s, support check 4 s, each voice chunk 10 s. Cancelling means we stop waiting *and* close the request, so we stop paying for answers we throw away. (OpenAI may still bill what it produced before the cancel.)
2. Start Google News together with the feeds. For a question with no shelf, also start the restricted web search at once, and cancel it if the trusted findings are already enough.
3. Cache restricted web-search findings for 15–30 minutes, by topic and language, like `FEED_CACHE`. Popular topics then need no new search, which saves 5–20 s.
4. In `searchWeb()`, set low reasoning and a `max_output_tokens`. Today it runs at the default reasoning level. If your API version supports `max_tool_calls`, use it, so "one search is enough" is enforced.
5. Later: progressive audio. Voice and play the first story while the rest is still being checked. That needs changes in the player, and it is the real fix for the slowest case.

**Files.** server/pipeline/rss.js, server/pipeline/openai.js, server/pipeline/voice.js, server/pipeline/episode.js.

**Cost and time.** It saves searches that are billed but ignored, and repeat topics get cheaper. Up to 8 s saved by not waiting for Google News before web search, and every step gets a ceiling.

**Risks.** On a slow day, tight deadlines make episodes shorter. That beats a stuck job. Cached findings can be 30 minutes old: fine for most news, not for a live event.

#### C2. Honest disclosure and error messages

**Change.** In `runEpisode()`:

- Build the outlet list from the findings that were actually spoken, for the `disclosure`, `sources_checked` and the "nothing found" line.
- Report `verified` as the number of distinct findings that spoken lines cite. Today it is the number handed to the writer (episode.js:243).
- When the writer fails or returns broken JSON, say "I couldn't put the briefing together this time." Today the listener hears that none of the outlets had a sentence that could be verified (episode.js:196-207). That blames the sources for our own error.
- Report the estimated length, not `band.max` (episode.js:231).

**Files.** server/pipeline/episode.js. **Cost and time.** None. **Risks.** None.

#### C3. Make docs, flags and tests match the live code

**Change.**

- `OPEN_WEB_FALLBACK`: either make it a real off switch for web search, or remove it from `.env.example`, docs/SOURCES.md and docs/TEAM.md. After A1 there is no open web left. A flag like `WEB_SEARCH=off` could stay, as a cost switch.
- Rewrite docs/SOURCES.md and the "A real episode" part of docs/V1_GUIDE.md to describe the live path. Fix `.env.example:5-6`, which still names NDR, tagesschau and BBC.
- Remove dead code, or mark it clearly: `scoutSources()`, `understandQuestion()`, `selectOutlets()`, `extractClaims()`, `FEEDS`. Do the same with the tests that only test it, or wire the code back in. Tests of unused code give false comfort.
- Drop `article_download_ms` and `claim_extract_ms` from the timings.

**Files.** .env.example, docs/SOURCES.md, docs/V1_GUIDE.md, server/pipeline/*.js, test/. **Cost and time.** None. **Risks.** None, as long as the tests for the live path are in place first.

#### C4. Small bugs

- `matchTopicShelf()` (scout.js:57): a tie returns no shelf, so "Does AI help climate research?" opens neither. Open both.
- Shelf keywords miss related words. "Moon", "Artemis" and "lunar" do not open the space shelf. A2's beats replace this.
- `searchUrl()` (rss.js:82): English always uses the US edition of Google News. Use the listener's country.
- `srcLinks()` (web/parts/app.js:557): links are HTML-escaped, but their scheme is not checked. A model-supplied `javascript:` address would be clickable, and an empty one opens the page itself. Allow http(s) only, and hide empty links.
- `loadSearch()` (rss.js:126) tags Dutch items as German. That is harmless today, but wrong the day the language is used.
- The Google News outlet name is taken from after the last " - " in the headline (rss.js:124-125). A headline that contains " - " breaks it. Use `<source>` instead.
- `writeScript()` allows 5,000 output tokens. A 10-minute script may hit that limit, and the broken JSON then turns into the wrong message from C2.
- In passing, outside these areas: `userIdFrom()` (jobs.js:59) reads the login token without checking it, and anyone who can reach `/api/jobs` can spend credit (up to 8 episodes per server run). That is fine on localhost. Fix it before you deploy.

### 4.6 Budget after the changes

Cost for a 3-minute English episode (*estimates*, see 4.1):

| Part | Today | After the changes |
|---|---|---|
| Voice | 10–12 cents (the script is a little short) | 11–13 cents (full length) |
| Writer | ~0.5 cent | ~0.6 cent |
| Web search | 0, or 1–2 cents, also when the answer is thrown away | 0, or 1–2 cents only when needed; cached; cancelled when not needed |
| Topic selector | — | ~0 cached; ~0.2 cent on a new topic |
| Support check | — | 0.2–0.4 cent |
| **Total** | **about 11–15 cents** | **about 12–16 cents** |

Time limits to set (the real times need measuring):

| Step | Today | Proposed |
|---|---|---|
| Feeds and Google News | 3.5 s, then up to 8 s, one after the other | 3 s, together |
| Topic selector | — | 0 s cached; up to 3 s on a new topic, alongside the feeds |
| Web search | 8 or 20 s, not cancelled | up to 10 s, cancelled, cached; skipped when trusted findings suffice |
| Writer | no limit | 12 s |
| Gate and support check | instant | up to 4 s |
| Voice | no limit; the first chunk alone | up to 6 s, all chunks together |
| **Total without web search** | no limit | **about 25 s** |
| **Total with web search** | 31.5 s before the writer even starts | **about 32–35 s worst case** |

The worst case, a brand-new niche topic that needs a web search, stays just above 30 seconds even after these changes. The search cache, starting the search at second 0 for topics without a shelf, and later progressive audio are what bring it under.

## Do this first

1. **A1: one door for every finding.** Check every finding against the vetted domains in one place in code. Filter Google News by the outlet's own address, limit web search to trusted domains, and drop prose "findings". *Why first:* it restores "every fact from a trusted source" for every topic, in about a day, with no new model calls, mostly by reusing code you already wrote. It is also step one of the full trust layer (A2).
2. **B3: close the gate's holes in code, with tests.** Findings must cite a source. Numbers must be in the cited finding, read in the right language and scale. Host lines may not report news. Move the gate into `checker/`. *Why:* today the gate lets through invented events, links that contradict their sentence, and unchecked German numbers. Code rules are free, fast and testable. And "never loosen a checker rule" will then cover the gate whose output the listener actually hears.
3. **B1: give the writer a briefing's worth of material.** More findings for longer episodes, dates, story groups, and the two prompt fixes ("welcome back… daily morning" and "competitors"). *Why:* the writer can only sound like a briefing if it has a briefing's worth of facts. This also makes up for the shorter scripts that steps 1 and 2 will cause.

After that: C1, to hold the 30 seconds. Then B2 and B4 together. Then A2.

## Words used in this review

- **Allow-list:** a list of the only things allowed. Everything else is refused.
- **Beat:** the area an outlet or reporter covers, such as space, cars or Hamburg.
- **Cache:** a saved answer that is reused for a while, so the work is not repeated.
- **Cancel (abort):** stopping a network request, not just stopping waiting for it.
- **Fail-closed (fail-safe):** when a check cannot run, the system refuses rather than letting things through.
- **Finding:** one piece of evidence with an outlet and a link. The code calls it a claim.
- **Gate:** the code that decides which script lines may be spoken.
- **Host talk:** lines in the host's own words that carry no news, such as greetings, questions and transitions.
- **JSON schema (structured output):** telling the model the exact shape of its answer, so it cannot invent fields or values.
- **Latency:** how long a step takes.
- **Live path:** the code that really runs when the listener presses the button.
- **Thread (through-line):** the one idea that connects the stories in an episode.
