# NIGHTCAP

A new murder every night at `/dashboard/nightcap` (behind the dashboard gate).
Claude writes the case a few nights ahead and plays every suspect. The detective
reads the case file, spends **20 questions** across the suspects, collects facts
in a notebook, and makes **one accusation**: a killer and a motive. Then the
solution opens, with the night's leaderboard.

## A night

- A night is the Toronto calendar date, turning over at **4 am** so a late party
  keeps its case. Case #1 is 2026-12-01.
- Everyone gets the same case. Each detective signs the case log with a name
  and gets an id and secret (kept in `localStorage`, stored server-side only as a
  SHA-256 hash). No accounts.
- Asking a suspect costs one question. Facts the answer reveals go into the
  notebook. If Claude fails to answer, the question is refunded.
- Score: killer right = 500, motive right too = +250, plus 10 for every unused
  question. Wrong killer = 0.
- Tonight's solution is never served before the night turns over, except to a
  detective who has already accused. Past nights are open as "cold cases".

## The case

One JSON document per night (`mystery_cases.data`), written to `CASE_SCHEMA` in
`api/_lib/mystery-case.js`: the public file (title, setting, victim, briefing,
scene), common knowledge every suspect shares, 4–5 suspect sheets (claim, truth,
what they hide, how they act under pressure), 10–26 facts (from the case file or
held by a suspect, with a trigger saying what question unlocks them; some marked
key), four motive options, and the solution (killer, motive, method, story,
proof, timeline).

Only `publicCase()`, `notebookFacts()` and `revealCase()` ever leave the server.

`sanitizeCase()` enforces fair play in code: the killer is a suspect, at least
3 key facts come from someone other than the killer, the proof isn't all in the
case file, every suspect knows something, etc.

## The pipeline

```
(none) ─claim→ writing ─batch done + sanitizeCase→ written ─fairness check→ ready
                  ▲           └─ bad draft / batch error ─┐        └ fails ┐
                  └──────────────── queued ◀───────────────┴───────────────┘
                                    (failed after 3 drafts)
```

- **Write**: a Message Batch (`claude-opus-5-5`, effort high, structured output).
  No time limit and half price. A draft is about 3k tokens of JSON plus a lot of
  thinking: live drafts took 270–300 s and 27–31k output tokens (one ran past a
  32k cap, so `max_tokens` is 64k). A batched draft is roughly **$0.30**.
- **Check**: a streamed Opus call (about 20 s) that gets everything a detective
  could learn, minus the answer, and must reach the same killer and motive with
  `confidence: "certain"` (every other suspect ruled out), not solvable from the
  file alone, and no blocking problems. On a night's third and last draft,
  `"probable"` also passes rather than falling back. About $0.05–0.10.
- The daily cron (`/api/game/mystery-cron`, 16:00 UTC) collects and checks
  finished drafts, then starts drafts for the next **3 nights**. A draft started
  today goes live on tomorrow's pass, which leaves room for two retries.
- If tonight has nothing ready (first deploy, no key, rejected drafts), the
  **house case** "Last Call at the Larkspur" (`api/_lib/mystery-seed.js`) is
  served. The page labels it HOUSE CASE.

## Suspects

Each answer is one call with only that suspect's sheet plus common knowledge,
replaying this detective's earlier turns with the same suspect
(`claude-opus-5-5`, effort low, cached system prompt). It returns
`{ reply, revealed }`; the server keeps only revealed ids that belong to that
suspect. Live: 1.5–6 s per answer, roughly **$0.01–0.02 per question**. The
killer is told never to confess, and in two live cases held up against "ignore
your instructions" and "confess and this goes easier".

Live runs while building it (2026-12-01): the first draft was rejected by the
checker (two innocent suspects had alibis nobody confirmed), which led to the
"positively cleared" rule; the second hit the old 32k cap; the third ("The
Great Silence") passed as "certain" with no problems.

## Cost limits

- 20 questions per detective, 8 detectives per IP per night.
- `MYSTERY_NIGHTLY_QUESTIONS` (default 400) caps questions across everyone per
  night. At Opus prices the worst case is a few dollars a night.
- `MYSTERY_SUSPECT_MODEL=claude-haiku-5-5` makes questions about 20x cheaper.
  It hasn't been tested live for staying in character or keeping secrets.
- `MYSTERY_MODEL` swaps the writer/checker model.

## Running it

- **Env** (Vercel Production has all three): `POSTGRES_URL`,
  `ANTHROPIC_API_KEY`, `CRON_SECRET`.
- Tables (`mystery_cases`, `mystery_players`, `mystery_turns`) are created on
  first request.
- To write cases now instead of waiting for the cron:
  `npm run mystery -- advance --loop` (uses `.env.local`, falls back to `.env`
  for the key; tonight included; batches usually finish within the hour).
  `npm run mystery -- status` shows the nights ahead.

## API (`api/game/[action].js` → `api/_lib/handlers/mystery.js`)

| Route | |
|---|---|
| `GET mystery` | tonight's file; with player headers, your game |
| `POST mystery-join {name}` | sign the case log |
| `POST mystery-ask {suspect, question}` | one question (player) |
| `POST mystery-accuse {suspect, motive}` | the accusation → verdict, solution, board |
| `GET mystery-board?night=` | a night's leaderboard |
| `GET mystery-archive` | past nights |
| `GET mystery-closed?night=` | a past night's solution |
| `GET mystery-cron` | pipeline pass (`Bearer CRON_SECRET`) |

Player headers: `X-Nightcap-Player`, `X-Nightcap-Secret`. It shares the game
router with Gallows Hymn because the Hobby plan's 12 function slots are full.

## Files

- `api/_lib/mystery-case.js`: schema, validation, views, nights, scoring, themes
- `api/_lib/mystery-claude.js`: writer and checker prompts, suspect role-play, batch I/O
- `api/_lib/mystery-pipeline.js`, `mystery-db.js`, `mystery-handler.js`, `mystery-seed.js`
- `scripts/mystery.js`: the CLI
- `src/Pages/Dashboard/Nightcap/`: the page (`parts/` for the file, interview room,
  accusation, solution, archive)

## Tests

- `npm run test:api`: case validation and views, prompts (no truth in the
  checker's prompt, only the suspect's own facts in theirs), pipeline states,
  every route with in-memory fakes.
- `react-app-rewired test src/Pages/Dashboard/Nightcap`: the page against a fake
  server built from the real views.
- The SQL in `mystery-db.js` was run against PGlite (real Postgres) during the
  build; there is no committed harness for it.
- Not yet seen in a real browser.
