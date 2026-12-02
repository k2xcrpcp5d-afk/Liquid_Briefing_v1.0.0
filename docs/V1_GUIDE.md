# Liquid Briefing, the version you can run

This is the guide for the first two weeks of the product. It is written for someone who is learning to code. The hackathon version (n8n, the workflow JSON, the old tests) is still in the repo, in `archive/n8n/`. It is a reference. It is not what starts when you type `npm start`.

## What you can do today

- Open the same page as the hackathon, on your own computer, with no API keys.
- Press the button and hear a **saved sample** episode about a made-up country, Norland. No OpenAI call, no ElevenLabs call.
- If you add your Supabase keys, login works the way it did at the hackathon.
- Open `/check`, paste an article and some claims, and see which claims the checker keeps. A claim survives only when its quote is copied from the article and the numbers agree with that quote.

What you cannot do yet (that is week 3): ask a real question and get today's news.

## The words on the command line

| You type | What it means |
|---|---|
| `npm install` | Download the three libraries this project uses (Express, Vite, dotenv) into `node_modules/`. Do this once, and again after someone adds a library. |
| `npm start` | Start the program. Leave this terminal open. The page is at http://localhost:3000 and the checker is at http://localhost:3000/check |
| `npm test` | Run the automatic checks. They use a made-up article, so they need no keys and no internet. You want every line to pass before you trust a change. |
| `npm run build` | Pack the page into a `dist/` folder for a future host. You do not need this to try the sample. |
| `npm run pages` | Rebuild the file GitHub Pages serves (`index.html` at the root). That public site still talks to the old n8n webhooks. |

`localhost` means "this computer". Port `3000` is just the door number the program listens on. Nothing is public until you deploy it later.

## How a click becomes a sample episode

1. The browser loads the page from the Node program.
2. With no Supabase keys, the page offers **Try the sample briefing**. That skips login. With keys, the old login and onboarding run instead.
3. The button sends a `POST` to `/api/jobs`. POST means "please start something". The server answers at once with a job id, then keeps working.
4. Every fraction of a second the page asks `GET /api/jobs/<id>`: "are you done?" GET means "just tell me". The waiting screen moves through the same stages as the hackathon (planning, reading, writing, checking, recording). For the sample those stages are a short timer, not real work.
5. When the status is `done`, the page downloads `/api/jobs/<id>/audio` and shows the transcript. Every factual line in the sample points at the fictional article.

The job lives in the server's memory. If `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set, the finished job is also written to the `jobs` table. The SQL for that table is `supabase/migrations/2026_12_02_jobs.sql`. Run it once in the Supabase SQL editor when you want jobs to be stored. Listeners can read only their own rows. The browser is not allowed to insert rows. The server does that with the service key, which never goes in the page.

## What each folder is for

| Folder | What lives there |
|---|---|
| `web/` | The listener page. `parts/` is the HTML, CSS, and behaviour from the hackathon. `src/main.js` is the small file Vite uses to glue those parts together and fill in the Supabase address from `.env`. |
| `server/` | The Node program. `index.js` is the file `npm start` runs. `app.js` is the list of addresses (`/`, `/api/jobs`, `/check`). `jobs.js` is the sample timer. `check-page.js` is the private checker page. `sample/` is the tiny audio file. |
| `checker/` | The strict claim checker, as ordinary JavaScript you can import. `validate.js` accepts or rejects a claim. `gate.js` rejects a spoken line that states news without a source. `fixture.js` is the made-up Norland article. |
| `personas/` | One JSON file per host (Pip, Tide, Flo, Brook, Rain). They describe depth, length, and tone. **Nothing reads them yet.** Week 4 will. You can open one and see the shape. |
| `test/` | The automatic checks. `npm test` runs every file here. |
| `supabase/` | The database description. `schema.sql` is the hackathon profiles and library. `migrations/2026_12_02_jobs.sql` is the new jobs table. |
| `archive/n8n/` | The hackathon, untouched: workflow JSON, the code that used to live inside n8n boxes, and the old test scripts. Do not build new features here. |
| `docs/` | This guide, plus the older hackathon notes. |
| `index.html` (at the root) | The public GitHub Pages site. It still calls the old n8n address. `npm run pages` rebuilds it from `web/parts/` so copy fixes (the ones in this branch) reach the public site without pointing it at your laptop. |

## Files you will open most often

- `server/app.js` — add a new address here.
- `server/jobs.js` — how a job moves from "running" to "done". Week 3 replaces the timer with the real pipeline.
- `checker/validate.js` — the rules a claim must pass. Read the comments. Do not loosen a rule to make a test pass. Add a case to `test/` that shows why the rule was wrong, then fix the rule.
- `web/parts/app.js` — what the browser does after a click.
- `web/parts/i18n.js` — every sentence the page says, in English, German, and Dutch.
- `.env.example` — the list of settings. Copy it to `.env` only when you have real Supabase values. `.env` is never committed.

## How to run it

```bash
npm install
npm test
npm start
```

Then open http://localhost:3000, choose **Try the sample briefing**, and press the start button. You should land on the player with the Norland sentence and a link that says **Read the article**. The sound is a three-second tone, not a voice. It is there so the play button and the timeline work. Week 3 is when a voice reads the words.

Open http://localhost:3000/check to try the checker. The box starts filled with the Norland article and one honest claim. Press **Check claims**. Change the quote to a paraphrase and press it again. The paraphrase must be rejected.

Paste the OpenAI and ElevenLabs keys into `.env`, save, and restart `npm start`. With both keys filled in, **Start briefing** reads NDR Hamburg, tagesschau and BBC, keeps only sentences the checker can tie to a quote, and speaks them with Pip's voice. That spends a little credit. Each server run stops after 8 real episodes. Leave either key empty and the button plays the saved sample instead. The Supabase address is already filled in. Login works without the service role key.

## What the tests are guarding

- `test/adversarial.test.js` — wrong number, wrong direction, wrong month, a percent swapped for percentage points, an invented "because", and similar attacks. All must be rejected. One honest sentence must pass.
- `test/holes.test.js` — three holes from the hackathon's web engine. A paraphrased quote must fail. A number that appears in a **different paragraph** of the same article must fail. A "reaction" line that reports news with no source must fail. A plain "good morning" must still pass.
- `test/harness.test.js` — runs the archived n8n scripts on the fictional article, the way the weekend tests did. The happy path may produce a script. The three sabotage modes must stop before any audio step. The new checker must agree on the honest claim.
- `test/app.test.js` — starts the server on a random port, creates a job, polls until it is done, and checks that the audio comes back. It also posts a good claim and a paraphrase to `/check`.

## What you still do by hand, outside this repo

The live n8n account was not changed by this work. Its start address is still public, and anyone who opens the GitHub Pages site can spend OpenAI and ElevenLabs credit. In the n8n editor, unpublish or switch off the workflow that owns `lb-start` (and, while you are there, `lb-status` and `lb-audio`) until you are ready to demo the old site. This repository cannot do that for you.

## A real episode

Type a question such as "Was gibt es Neues in Hamburg?" and press start. A 3 minute request is written to last between 170 and 200 seconds. The search looks across the web for that topic, then reads the pages, and Pip only speaks sentences whose quotes were found there. If too little could be checked, the player says so instead of inventing news. The saved sample tone is only used when a key is missing.
