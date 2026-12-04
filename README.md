# Liquid Briefing v1.0.0

**Building the real version?** Start with [docs/V1_GUIDE.md](docs/V1_GUIDE.md). From this folder: `npm install`, then `npm start`, then open http://localhost:3000. The hackathon n8n workflows are kept in `archive/n8n/` and are not what `npm start` runs. The public site is still `index.html` on GitHub Pages.



A personal audio news briefing you can check. Built for the Sourcera track "The Liquid Briefing" at the MAIN Summit Hackathon, Maastricht (20–21 Nov 2026).

Dewey and his crew (Pip, Tide, Flo, Brook, Rain) pick the day's stories for one listener, write a short spoken briefing in the voice of the host the listener chose, check every sentence against the source article, and read it out with ElevenLabs. **Every factual sentence links to the article it came from.** No investment advice.

- **Languages:** English, German, Dutch (briefing and website)
- **Stack:** n8n (Code + HTTP nodes, Data Tables), OpenAI, ElevenLabs, Supabase (auth, profiles, library), static page on GitHub Pages
- **Live page:** `index.html` in this repo (GitHub Pages); it talks to our n8n webhooks and Supabase

## How it works

```
Newstex feed (JSONL)
 → A  ingest & group          translations merged, exact copies dropped, articles grouped into stories (rules, no LLM)
 → E  add archive             older Zacks articles (28 Jul – 11 Nov) stored as one-article stories, findable by search
 → D  pre-extract             every article once: claims with an exact evidence quote, checked by code, cached in lb_claims
 → B  personal briefing       per listener: profile → search over ALL articles → planner → writer → fact check → gate → TTS
 → C  website + API           serves the page, job status (with real progress) and the audio
```

**Trust, in order**
1. Claims are extracted with an exact quote from the article (`gpt-5-mini`, strict JSON schema).
2. Code checks each claim: the quote, numbers, unit, period, comparison basis, direction, estimate vs actual, attribution, causality and advice. About 40 % of proposed claims are rejected here.
3. The writer (`gpt-6.1-terra`) may only use verified claims. Hosts change tone and order, never facts.
4. An LLM fact checker (`gpt-5-mini`) can only remove or repair sentences. A repaired sentence must pass the number checks again, and it must not change a figure's comparison basis, direction or estimate status.
5. The gate is fail-closed: unchecked text never reaches the audio.
6. IDs and source URLs are attached in code, never by a model.

**Fit to the listener**
- Onboarding quiz → one of five hosts. Each host has its own topics, sentence pattern, number style, words it uses and never uses, and voice.
- Profile: name, country (weights regional news), language, companies and topics to follow, usual length.
- "Today" box: a free-text question. It is searched against the headline, summary and full text of every article, including the archive, and the hits always reach the planner (`gpt-6.2-sol`).

**Listening**
- ElevenLabs `eleven_v4_turbo`, one premade voice per host (Pip: Will, Tide: Daniel, Flo: River, Brook: George, Rain: Matilda).
- Transcript follows the speech using ElevenLabs timestamps. Tap a line to jump; every fact has its source link.
- Library: every briefing is saved to the listener's account (Supabase), newest first, with audio.

## v2: live web research

The Newstex dataset is deleted after the hackathon. v2 researches every episode live:

```
profile + question + length + host
 → Plan research      1–3 parallel briefs (answer / context / side facts), more for longer episodes
 → OpenAI research    Responses API + web_search, restricted to ~70 trusted outlets and official sources we can read back
 → Fetch source       n8n reads every cited page itself
 → Verify facts       the quote must be on the page (≥ 80 % verbatim) and every number too, else the fact is dropped
 → Writer             the host tells one story at the chosen length (stronger personas); a second pass adds context if it is short
 → Build script & gate  drops any segment with a number or news fact without a verified source, or anything that sounds like advice
 → ElevenLabs (timestamps) → result for the website (same API as v1)
```

- Code: `code/v2/40–47`, builder `build_workflow_b2.js`, workflows `out/liquid-briefing-B2-web*.workflow.json`.
- Outlets that block automated reading (Reuters, AP, FT, WSJ, Bloomberg, NYT, Axios) are not searched, because their facts could never pass the check.
- Live runs (21 Nov 2026): 3 min EN (Pip) 85 s to ready, 19 of 20 facts verified; 5 min DE (Tide) 85 s, 22 of 25; 10 min NL (Rain) 110 s, 17 of 35 (blocked or unreadable pages).
- Cost per episode, measured: research + writing about $0.20–0.25, voice about $0.04 per 1,000 characters; about $0.30 for 3 minutes and $0.45 for 5 minutes.
- Speaking rate is calibrated per language and voice speed (EN 2.8, DE 1.9, NL 2.55 words per second at speed 1.0).

## Repository

| Path | What |
|---|---|
| `index.html` | The built website (GitHub Pages). Same as `web/site/index.html` |
| `web/parts/` | Website source: `body.html`, `app.js`, `i18n.js` (EN/DE/NL), `liquid-crew.js` (animated glossy crew), `dewey.js`, CSS |
| `web/build_page.js` | Builds the page from `web/parts/*` + a config (`web/config.json` / `web/config.site.json`) |
| `code/` | Every n8n Code node, one file each. `*.tmpl.js` get shared helper regions inserted at build time; never edit `*.built.js` |
| `build_workflow_*.js` | Generate the importable n8n workflows into `out/` (`a`, `b`, `c`, `d`, `e`; `build_workflow.js` = the M2 test bench) |
| `out/*.workflow.json` | Ready-to-import workflows. `TEAM-INSTANCE` = credentials pre-linked for our n8n |
| `out/answer_key.json`, `topic_map.json`, `dataset_profile.json` | Grouping answer key (IDs only), topic → section map, dataset statistics (counts only) |
| `out/expected_*.json` | Expected outputs of the M2 test bench (fictional fixture) |
| `supabase/schema.sql` | Tables `profiles`, `briefings` and storage policies (RLS: users see only their own rows) |
| `docs/WEBSITE.md` | Website, hosts, languages, onboarding, library, setup |
| `docs/history/` | Earlier handoff docs (M2, workflows A/B) |
| `*.js` in the root (`harness*.js`, `grouptest.js`, `adversarial.js`, `realtest.js`) | Local tests without n8n |

## Setup

1. **n8n credentials:** "OpenAI account" (OpenAI API) and "Header Auth account" (Header Auth, name `xi-api-key`, value = ElevenLabs key). Keys live only in n8n credentials, never in code or exports.
2. **Supabase:** run `supabase/schema.sql`. Authentication → Email → "Confirm email" off. Put the project URL and publishable key into `web/config.json`.
3. **Build:** `node build_workflow_a.js`, `node build_workflow_b.js instance`, `node build_workflow_c.js`, `node build_workflow_d.js instance`, `node build_workflow_e.js`.
4. **Import** each `out/*.workflow.json` into n8n (into an empty workflow), save and publish.
5. **Data:** run A with the dataset files, then E (upload `zacks.jsonl`), then D (`GET /webhook/lb-preextract?limit=300&from=2026-07-01`, repeat until nothing is left).
6. **Website:** `node web/build_page.js web/config.site.json web/site/index.html` and publish `index.html`.

## Tests

```bash
node grouptest.js            # grouping against the answer key (needs the dataset in ./data)
node harness.js none         # M2 claim checks on the fictional fixture
node adversarial.js          # attacks on the claim checks (wrong basis, paraphrased quote, advice, …)
node harnessB.js "<about me>" "custom (use my text)" 90   # Workflow B with fake models
```

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs on every pull request and every push to `main`. It is free and uses no secrets, no `.env` file and no API keys. It never generates a briefing.

- **Install:** `npm ci` if there is a `package.json` and a `package-lock.json`. A `package.json` without a lockfile fails on purpose: commit the lockfile (CI never runs `npm install`).
- **Lint:** `npm run lint` if `package.json` has a `lint` script, otherwise skipped.
- **Test:** `npm test` if `package.json` has a `test` script, otherwise skipped.
- **Node version:** `.nvmrc`, else `engines.node` in `package.json`, else Node 22 (LTS), because nothing pins a version yet.
- **No paid calls:** `.github/scripts/network-guard.cjs` blocks every connection to OpenAI and ElevenLabs. If a test tries one, CI fails, even when the test catches the error. Mock these services instead (replacing `global.fetch` is enough). Try it locally: `NODE_OPTIONS="--require ./.github/scripts/network-guard.cjs" npm test`.

Without a `package.json` (the hackathon code), CI only checks the guard and passes. The root scripts above are not run in CI; most need the dataset in `./data`.

## Data and licence

- The Newstex dataset is provided for the hackathon only. **It is not in this repository** and must be deleted after the event (`data/` and `*.jsonl` are git-ignored).
- No article text, excerpts or evidence quotes are committed. The page shows only our own sentences, publisher names, headlines and links.
- The Supabase key in `web/config*.json` and `index.html` is the publishable (public) key; access is protected by row-level security.
- Before or right after the demo: unpublish workflow B (anyone with the URL can start briefings) and delete the Data Tables with article text.
