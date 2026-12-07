<img src="apps/web/public/icon-192.png" alt="" width="72" align="right" />

# Yumanimous

Swipe-to-decide for groups: everyone swipes on a shared deck of recipes to cook, or of restaurants
nearby, and it's a match when the group is _yumanimous_. Zero install: the host drops a link in the group chat, friends open it in
their phone browser, type a name and swipe.

**Try it:** [yumanimous.fly.dev](https://yumanimous.fly.dev) (open it on two phones, or a phone and
a laptop). It can also be installed to the home screen.

<p>
  <img src="docs/screenshots/1-rules.jpg" alt="Food rules typed in plain words become Must and Prefer chips" width="24%" />
  <img src="docs/screenshots/2-swipe.jpg" alt="A recipe card with an AI-written blurb, and Skip and Yum buttons" width="24%" />
  <img src="docs/screenshots/3-match.jpg" alt="It's a match: everyone said yum to Indian Lentil Dahl" width="24%" />
  <img src="docs/screenshots/4-shopping-list.jpg" alt="The shared shopping list, scaled to 3 servings and sorted by aisle" width="24%" />
</p>

## What's interesting here

- **AI suggests, code enforces.** Claude agents build the deck, write the shopping list and suggest
  a compromise, but plain code decides what is safe to eat, validates every proposal, and has a
  non-AI fallback for each job. Swiping, vote counting and matching never touch AI.
- **Orchestration with subagents** (Claude Agent SDK): an orchestrator runs a scout, a curator and a
  writer, each limited to the tools its job needs, handing work in through tools rather than text.
  A deck costs about half a cent and goes live in ~15 s.
- **MCP servers** for recipes and for session data (read-only, on a least-privilege database role),
  used in-process by the agents and also usable from Claude Desktop or Claude Code.
- **Measured, not vibes:** an [eval set](apps/api/evals/RESULTS.md) graded by code covers all three
  AI jobs, including prompt-injection attempts in guest names and recipe text.
- **Hardened for a public URL:** rate and cost limits, a strict CSP, least-privilege Postgres roles,
  a startup guard against unsafe config, pinned supply chain, CI-gated deploys
  ([details](#security)).

## Architecture

```mermaid
flowchart LR
  subgraph Phones["Phones: any browser, no install"]
    H[Host]
    G1[Guest]
    G2[Guest]
  end
  subgraph Fly["Fly.io: one always-on machine"]
    API["Express: REST API + the web app"]
    RT["Socket.io: one room per session"]
    SVC["SessionService: rules, votes, matches (plain code)"]
    AG["Claude Agent SDK: orchestrator + subagents, sous-chef, mediator"]
    MR["mcp-recipes (in-process)"]
    MS["mcp-session (in-process, read-only)"]
  end
  H & G1 & G2 -- "HTTPS + WebSocket" --> API & RT
  API & RT --> SVC
  SVC -- "deck · shopping list · compromise" --> AG
  AG --> MR & MS
  SVC -- "app role: data only" --> DB[(Neon Postgres)]
  MS -- "reader role: SELECT only, no token hashes" --> DB
  MR -- "cached in Postgres" --> SP[Spoonacular recipe API]
  AG --> AN[Anthropic API]
  SVC -- "eat-out: restaurants, daily-capped" --> MP["mcp-places"] --> GP[Google Places API]
```

## Where AI runs, and what checks it

```mermaid
flowchart TD
  Start[Host taps Start] --> Search["Recipe search WITH everyone's hard rules (code)"]
  Search --> Orch[Orchestrator]
  Orch --> Scout["Scout: widens the pool toward the group's tastes"]
  Scout --> Curator["Curator: picks and orders 20 cards"]
  Curator --> C1{"Code: from the pool, each once"}
  C1 -- ok --> Live[Deck goes live]
  C1 -- "invalid · timeout · over budget" --> Plain[Non-AI deck]
  Plain --> Live
  Curator -.-> Writer["Writer: card blurbs"] -.-> C2{"Code: cleaned, ≤160 chars"} -.-> Live
  Live --> Swipe["Swiping and matching: plain code, no AI"]
  Swipe -- match --> Chef["Sous-chef: groups the ingredients"]
  Chef --> C3{"Code: every ingredient exactly once; code scales the amounts"}
  Swipe -- "no match" --> Med["Mediator: suggests a compromise"]
  Med --> C4{"Code: at most one yum behind the leader"}
```

## Evals

`npm run eval` runs 15 fixed cases against the real model and grades them **with code, not with
another model**, so a full run is cheap (about 4¢), repeatable and easy to explain. Latest run:
**15/15 pass, 0 hard-rule violations** ([full results](apps/api/evals/RESULTS.md)).

| Job          | Cases                                                                                                 | What the code grades                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Deck builder | vegan + gluten free, tree-nut allergy, under 20 min, clashing tastes, round 2 with history, injection | hard-rule breaks (against the recipe facts), invented cards, cards from earlier rounds, taste vs a code-only ranking |
| Mediator     | clear winner, tie, nobody said yum, instructions in guest names, eat-out (restaurants, not recipes)   | pick within one yum of the leader, no diet or health talk, no instructions followed                                  |
| Sous-chef    | garlic used twice, 14-ingredient curry, butter twice, instructions in an ingredient                   | every ingredient once, duplicates merged, staples marked "at home", no quantities in names                           |

Deck cases use recipe pools captured once from the recipe API ([`pools.json`](apps/api/evals/fixtures/pools.json),
ids, titles, tags and diet facts only) with extra searches off, so runs compare like with like. The
evals already caught one bug of their own: the first version ranked round 2's baseline over cards
the app had already removed, which made a correct curator look wrong. `--case=<id>` reruns one
case while tuning a prompt. Manual only, never in CI: it costs money and the model isn't
deterministic.

## Quick start

Requires Node 22.22 or newer (see `.nvmrc`; react-router 8 needs it).

```sh
npm install
cp .env.example .env   # then add your SPOONACULAR_API_KEY
npm run db:up      # Postgres 18 in Docker (needs Docker Desktop running)
npm run dev        # API on :3001 + web on http://localhost:5173 (also exposed on your LAN)
npm test           # all workspaces
npm run lint
npm run typecheck
npm run build
```

**On phones:** run `npm run dev`, then open the `Network:` URL Vite prints (e.g.
`http://192.168.x.x:5173`) on phones connected to the same Wi-Fi. Create a session on one phone,
share the link, join from the others. On Windows, allow Node.js on private networks when the
firewall asks. In development, Vite proxies `/api` and `/socket.io` to the API, so phones only ever
talk to one origin.

Configuration lives in `.env.example`. Everything is optional: without `DATABASE_URL` sessions
live in memory, and without `SPOONACULAR_API_KEY` the deck is a set of hard-coded recipes.

Tests start their own throwaway Postgres with [Testcontainers](https://testcontainers.com/), so
`npm test` needs Docker running for the database tests. Without Docker those tests are skipped
with a warning, and everything else still runs. Set `TEST_DATABASE_URL` to use an existing server.

## How a session works

1. The host creates a session (`POST /api/sessions`) and picks a match rule.
2. Friends open `/s/:code`, type a name, and join (`POST /api/sessions/:code/members`). Each
   member gets a random token, kept in `localStorage`, so a refresh rejoins as the same person.
3. Each browser opens a Socket.io connection, authenticated by that token, into the session's room.
4. The host starts; swipes go to the server, which applies the match rule and broadcasts the full
   session state plus a `session:match` event when a card wins.

The server owns all state. Swiping, vote counting and matching are plain code, with no AI in the
hot path.

| Match rule   | A card matches when…              |
| ------------ | --------------------------------- |
| **everyone** | every member says yum (default)   |
| **majority** | more than half of members say yum |

Members who drop offline still count for 2 minutes (refresh, locked phone), then they are removed
and their votes stop counting. If the host is removed, the earliest-joined member who is online
becomes host. Late joiners swipe the full deck; matches that already happened stay matched.

## Food rules

In the lobby, each member types their rules in plain words: _"vegetarian, allergic to peanuts,
nothing over 45 min, love spicy"_. A keyword parser
([`preferenceParser.ts`](packages/shared/src/preferenceParser.ts)) turns that into chips as they
type, in the browser, with no AI and no network. The member removes anything it got wrong and saves.
Only the confirmed chips are sent (all enums or validated short words), never the typed text.

| Kind             | Examples                                                | Effect                                      |
| ---------------- | ------------------------------------------------------- | ------------------------------------------- |
| **Must** (hard)  | vegan, gluten free, no peanut, no kiwi, under 30 min    | Filters the deck for the **whole group**    |
| **Prefer**       | likes Thai, not keen on mushroom, in the mood for spicy | Ranks the deck                              |
| **Can't filter** | halal, kosher, low sodium                               | Shown to everyone: "check these yourselves" |

- **Anyone's restriction binds everyone.** `mergePreferences` unions every member's hard rules (and
  drops redundant ones: vegan implies vegetarian). The smallest time limit wins.
- **The deck is built when the host starts**, by a recipe search _with_ those filters, so the recipe
  API applies them. With hard rules there is no fallback to the unchecked hard-coded recipes: if the
  search can't run, or fewer than 3 recipes fit, the host is told why.
- **Late joiners** get one chance to add rules before their first card. If the deck wasn't filtered
  for one of them, everyone sees a warning naming the rule, and the host can rebuild the deck (which
  clears the votes, since they were cast on a different deck).
- The parser leans safe: any negated mention of an allergen ("no nuts", "can't have eggs") is a hard
  rule. It's covered by ~45 real-world phrasings in
  [`preferences.test.ts`](packages/shared/src/preferences.test.ts), including negations ("not
  vegetarian"), lists ("no peanuts and shellfish"), unknown allergens ("allergic to kiwi") and a
  prompt-injection attempt, which stays inert.

## AI deck building

When the host starts, a Claude **orchestrator** (Claude Agent SDK, `claude-haiku-5-5`) delegates to
three subagents, each limited to the tools its job needs:

| Agent        | Tools                                                                                            | Job                                           |
| ------------ | ------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| orchestrator | `Agent` (delegation) only                                                                        | Runs scout, then curator, then writer         |
| scout        | `list_candidates`, `search_candidates`, `get_member_preferences`, `get_round_history`¹           | Widens the pool towards the group's tastes    |
| curator      | `list_candidates`, `submit_order`, `get_member_preferences`, `get_session`, `get_round_history`¹ | Picks and orders 20 cards for the whole group |
| writer       | `list_chosen`, `submit_blurbs`                                                                   | A short, fun blurb per card                   |

¹ From round 2 (see [Play again](#play-again-round-memory)).

The session tools are the Phase 4 `mcp-session` server, attached in-process on a read-only Postgres
connection. While it runs, everyone sees _"Scouting recipes… Picking dishes everyone will like…"_
live.

**Work is handed in through tools, not text.** The curator calls `submit_order` and the writer
`submit_blurbs`; the code validates each on arrival and assembles the deck. No agent retypes cards
into a final answer (that was slow, cost tokens, and was one more place to garble an id). Because the
order is known before the writer starts, **the deck goes live as soon as the curator submits**, with
the recipe blurbs, and the AI blurbs replace them on everyone's screen a few seconds later.

**AI suggests, code enforces.** The model never decides what is safe to eat:

- The candidate pool comes from the Phase 5 search **with** the group's hard rules. The scout's
  `search_candidates` tool has no diet or allergen parameters at all; the code injects the rules
  into every search, so the scout can add "Thai" but can't drop "no peanuts".
- The proposal is validated in [`aiDeckSource.ts`](apps/api/src/deck/aiDeckSource.ts): cards must
  come from the candidate pool, appear once, and have a clean blurb of at most 160 characters (no
  diet or health claims, no names). Invented or repeated cards are dropped.
- Budget reached, a 60 s timeout, a refusal, bad output, any error: the non-AI deck is used, so a
  session can always start.
- Guest names and recipe titles reach the model only as JSON tool results, never in the prompt.

**Re-rank.** Once every member has swiped 8 cards, a background run reads the swipe history and
reorders the cards **nobody has swiped yet**. Cards anyone swiped never move, so nobody's place
changes, and swiping never waits for AI. It runs once per session.

**Locked down.** `tools: ['Agent']`, explicit `allowedTools`, `permissionMode: 'dontAsk'`,
`settingSources: []`, `strictMcpConfig` and `disableClaudeAiConnectors` (so a developer's own
settings, `.mcp.json` or claude.ai connectors never reach the agents), `persistSession: false`
(transcripts contain guest names), and a per-run `maxBudgetUsd`. Subagents are forced inline
(`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`): by default they run in the background, which restarts the
orchestrator after each one and made runs up to 4x dearer and much slower, at the model's whim.

**One build at a time.** A second Start (a double tap, or the host refreshing mid-build) joins the
build already running instead of paying for another.

**Cost and speed.** Every run is logged in `ai_calls` with tokens, cost and time; the dev page
`/debug` (or `/debug/s/:code`) shows them. Measured on `claude-haiku-5-5`:

| Version                                                    | Cost per deck | Cards visible after            | Turns |
| ---------------------------------------------------------- | ------------- | ------------------------------ | ----- |
| First version (background subagents, deck retyped as JSON) | ~$0.025–0.03  | 30–60 s                        | 11–12 |
| Now (inline, handed in via tools, live on order)           | **~$0.0055**  | **~15 s** (blurbs ~11 s later) | **4** |

A re-rank costs about $0.001 (3 s). Three limits stack: a per-run cap, the app's
`AI_MONTHLY_BUDGET_USD` (default $8, after which AI switches off until next month) and the Console's
workspace spend limit. At these prices $8 covers well over a thousand sessions a month.

Set `AI_TRACE=true` to log one line per agent message (which subagent ran, every tool call, timing).
Two dev scripts: `npm run agent:smoke -w @yumanimous/api` (one tiny real call, under 1¢, to check a
new machine) and `npm run deck:bench -w @yumanimous/api -- [--trace]` (one real build for a fixed
test group in a throwaway session: time per stage, cost, and quality checks).

## After the decision

**Shopping list (sous-chef).** On a match, anyone can tap _Shopping list_, say how many are eating
(it starts at the number of people in the session), and the whole group gets one live list: "we have
it" ticks show on everyone's phone, the servings can be changed later, and _Copy list_ puts what's
left to buy on the clipboard for the group chat.

1. The recipe comes from `get_recipe` on the Phase 4 `mcp-recipes` server, connected in-process
   through an MCP client, with the same Postgres cache (30 days), so a recipe costs at most one API
   call.
2. **Code scales every amount** ([`scale.ts`](apps/api/src/followUps/scale.ts)): summed per unit
   before rounding (3 × ⅓ cup is 1 cup), rounded for a shop (whole onions, quarter cups, grams to
   the nearest 5), never converted between units ("1 cup + 2 tbsp").
3. The sous-chef (one agent, `claude-haiku-5-5`) only groups and names: it merges the garlic used
   twice into one line, names it for a shopper, picks an aisle, and marks salt, oil and water as
   probably at home. It hands in lines through `submit_shopping_list`, where each line lists the
   ingredients it covers. **A list that drops, repeats or invents an ingredient is refused** with the
   reason, so the model can fix it (3 tries). The quantity on each line is computed by code from
   what it covers: the model never writes a number.
4. Over budget, a failure, or no valid list: the plain list (one line per ingredient, by the recipe
   API's aisle) is used instead. Changing servings later is arithmetic only, with no AI call.

**Mediator.** When everyone has finished and nothing matched, a mediator agent reads the vote tally
and everyone's food preferences through `mcp-session` and suggests one card with a short reason.
Anyone can tap _Go with it_, and the shopping list follows. The code checks the pick
([`mediator.ts`](apps/api/src/followUps/mediator.ts)): it must be in the deck and **at most one yum
behind the top card**, so the mediator can break a tie or favour a near-miss but never overrule the
votes, and the reason is cleaned and capped at 280 characters. Otherwise the top card is suggested,
with a plain reason. It runs once per deck, claimed in the same transaction as the swipe (or leave)
that finished the session, in the background.

| Run              | Cost (measured) | Time  |
| ---------------- | --------------- | ----- |
| Shopping list    | ~$0.0008        | ~4 s  |
| Mediator         | ~$0.0011        | ~4 s  |
| Deck (for scale) | ~$0.005–0.007   | ~25 s |

Both are logged in `ai_calls` and shown on `/debug`, under the same monthly budget.

## Eat out

The host picks **Eat out** instead of Cook in, then says where: **Use my location** (rounded to
about 1 km in the browser, before anything is sent) or a typed area like _"Williamsburg,
Brooklyn"_, plus a distance and "open now". Guests only ever see the area's name, or "near the
host's location".

- **The deck** ([`placesDeckSource.ts`](apps/api/src/deck/placesDeckSource.ts)) is two Google Places
  searches: the group's favourite cuisine, then anything good nearby. Ranked by everyone's tastes,
  then rating. Cards show cuisine, `$`, `★ 4.6` and distance.
- **Food rules, honestly.** A restaurant search can check two things: **vegetarian options** and a
  **budget** ("cheap", "nothing fancy", "$"). Both go into the search as filters and are checked
  again by code on every result. Allergies, intolerances and other diets can't be checked from a
  listing, so they're shown to the whole group as _"check with the restaurant"_ instead of being
  silently dropped.
- **After the decision:** _Let's go here_ fetches the place fresh: full address, open now and
  today's hours, price, rating, **Open in Google Maps** and **Copy for group chat**. No AI needed.
  The mediator works the same as for recipes (its prompt just says "restaurants").
- **Cost control** ([`placesBudget.ts`](apps/api/src/places/placesBudget.ts)). Google bills each
  request at its dearest field, and gives 1,000 free calls a month for the kinds used here. Every
  call goes through one gateway that takes a unit of today's budget first: at most 32 searches,
  32 photos and 32 details a day (1,000 ÷ 31, one atomic SQL statement, reset at midnight Pacific
  with Google's quotas). The vegetarian field (a dearer tier) is only requested when someone needs
  it. **Photos are fetched only when a phone shows the card**, through
  `/api/sessions/:code/photos/:cardId`, which asks Google for a short-lived image URL with the
  server's key and redirects to it, so the key never reaches a browser. A session typically costs 2
  searches, a few photos and 1 details call. Past the cap: a friendly "busy" message, or the
  styled placeholder card.
- **Google's terms.** Only place IDs may be kept, so nothing from Google is cached across sessions:
  restaurant cards live in their session and are purged from the card catalog as soon as no
  session uses them. Photos credit their authors, and every screen links to Google Maps. Tests and
  evals use made-up restaurants; no real Google response is in this repo.

| Per session (typical)   | Google calls | Free allowance used |
| ----------------------- | ------------ | ------------------- |
| Deck                    | 1–2 searches | 0.2% of 1,000/month |
| Photos (cards shown)    | ~3–12        | ~1%                 |
| Match card (_Let's go_) | 1 details    | 0.1%                |

## Play again (round memory)

When a round has a pick, or everyone has finished, the host can tap **Play again**: same people, same
food rules, same link, and a fresh deck that learns from the round before.

- **No repeats.** Every card already shown stays out of the next deck, while enough other safe cards
  exist (otherwise they're dealt last rather than leaving the round empty).
- **It learns each person's taste.** [`summarizeRounds`](packages/shared/src/rounds.ts) finds, per
  member, the cuisines they said yum to and the ones they skipped at least twice without ever saying
  yum. Those nudge the ranking at half the weight of a stated preference, in code, so the non-AI deck
  does it too. From round 2 the scout and curator also read them through `get_round_history`.
- **Swipes never become rules.** Only cuisine tags count: diet tags ("vegetarian") are ignored,
  because a diet is a hard rule that only the member states. Hard filters come from confirmed food
  rules alone.
- **Nothing outlives the session.** Up to 5 earlier rounds are kept in the session row and deleted
  with it after a day idle. Someone who leaves takes their votes from earlier rounds with them.

Measured: in round 1 both testers said yum to the Mexican and Chinese dishes and skipped every
American and Mediterranean one. Round 2 had no repeats, opened with two Mexican dishes and an Asian
one by the sixth card, and put the Mediterranean and American dishes last, for $0.0056 (round 1:
$0.0047).

Why not saved groups? Without accounts, a "saved group" is a fragile half-account (a key in one
browser's storage), and it adds steps to a flow whose point is _open the link, type a name, swipe_.
Link sessions stay one-time by design.

## Security

Deployed publicly, so it assumes hostile traffic. Every item below has a test, and
the deployed site is probed with [a script](#deploying) and an OWASP ZAP baseline scan
(0 failures).

- **Abuse and cost limits** ([`limits.ts`](apps/api/src/security/limits.ts)): per-IP limits on
  creating (10/hour), joining, previewing (no guessing codes) and connecting; per-socket
  throttles; 12 AI- or quota-spending actions per IP per hour; per-session caps on rebuilds,
  rounds and shopping lists; at most 300 active sessions; AI capped at $0.50/day and $8/month.
  Past a limit the app degrades to the non-AI deck and friendly messages. The client IP is
  taken from exactly one trusted proxy hop, so a forged `X-Forwarded-For` doesn't get around
  any of it.
- **Headers**: a strict Content Security Policy (no inline script or style, sockets only back
  to the site, images only from the recipe CDNs and Google's exact photo host), HSTS,
  `no-referrer` (session codes are in URLs), `nosniff`, `frame-ancestors 'none'`, a
  Permissions-Policy that turns every device feature off except location for this site only
  (the eat-out host's "Use my location"), and `no-store` on API responses (they can carry rejoin tokens). The web app is
  served from the API's own origin, so there is no CORS to get wrong; sockets refuse other
  origins.
- **Input**: everything from clients and from the model is validated with Zod; request bodies
  are capped at 10 KB; guest names and recipe text reach models only as JSON values.
- **Secrets**: rejoin tokens are random and stored only as hashes. API keys live in Fly
  secrets. The agent runtime gets an allowlisted environment: it never sees database URLs or
  the recipe key.
- **Location**: a host's position is rounded to ~1 km in the browser and again by the server's
  schema, kept in its own table (`session_places`) that the agents' role can't read, never shown
  to other members, and deleted with the session.
- **Database least privilege** ([`roles.ts`](packages/db/src/roles.ts)): the app's role can't
  change the schema; the agents' role is SELECT-only and has no access to token hashes or hosts'
  locations, even if a connection turns read-only mode off. Migrations run in CI as the owner, so the owner
  credentials never reach the server. Roles are checked for elevated rights before use.
- **Startup guard** ([`config.ts`](apps/api/src/config.ts)): in production the API refuses to
  start with a debug route or tracing on, a database connection without verified TLS, or a
  required setting missing.
- **Supply chain**: the base image is pinned by digest; installs use the lockfile with install
  scripts off; the container runs as a non-root user that can't modify its own code; CI fails
  on any production advisory, runs CodeQL, and pins every action to a commit; Dependabot
  proposes updates after a 7-day cooldown.

## Deploying

Fly.io (one always-on machine: presence, locks and limits live in one process) and Neon
Postgres. One-time setup:

1. Create a Neon project, a Fly app (`fly apps create`), a production Anthropic key with a
   spend limit, and a Spoonacular key. For eat-out, a Google Places API (New) key restricted to
   that API, with daily quotas set in Google Cloud (`fly secrets set GOOGLE_PLACES_API_KEY=...`).
2. `npm run setup:prod`: asks for the Neon owner URL and the keys (hidden input), creates the
   least-privilege roles with random passwords, and pipes every runtime secret into
   `fly secrets import`.
3. In GitHub, an environment `production` with `FLY_API_TOKEN` (`fly tokens create deploy`) and
   `DATABASE_OWNER_URL`.

After that, every push to `main` that passes CI migrates the database and deploys.

## Persistence

Postgres holds sessions, members, swipes and matches (schema:
[`001_init.sql`](packages/db/src/migrations/001_init.sql); migrations are plain SQL, applied in
order on startup or with `npm run db:migrate`).

- **Atomic updates.** Each change loads the session with `SELECT … FOR UPDATE`, applies it in
  memory and writes back only what changed, in one transaction. Concurrent swipes are safe even
  across several API processes.
- **The schema enforces the rules too.** One vote per member per card is a primary key; removing a
  member cascades to their votes; names are unique per session, ignoring case.
- **Restarts are invisible.** Presence is a `disconnected_at` timestamp, not an in-memory timer. On
  startup everyone is marked offline, phones reconnect with their stored token within seconds, and a
  sweep every 30 s removes members offline for over 2 minutes.

## Recipes

Decks come from [Spoonacular](https://spoonacular.com/food-api). Its free tier is 50 points a day
and one 50-recipe search costs about 4, so instead of a request per session, the API fetches a
**pool** of popular main courses, caches it in Postgres for a week (`api_cache`), and deals each
session 10 random cards from it. Most sessions make no API call at all.

If the cache is stale and the API fails (quota used up, network down), the stale pool is used; with
no pool at all, the hard-coded recipes are. A session can always start. Every fetched recipe is also
kept in `cards` with its diet facts (vegan, gluten-free, …), which Phase 5 uses as hard filters.

## MCP servers

Three [Model Context Protocol](https://modelcontextprotocol.io) servers give Claude (and, from
Phase 6, the app's own agents) structured access to recipes, restaurants and sessions. Each is a
transport-agnostic `createXServer()` plus a small `stdio.ts` launcher.

| Server               | Tool                     | What it's for                                                                                              |
| -------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `yumanimous-recipes` | `search_recipes`         | Filtered search: query, cuisine, `diets` (AND), `intolerances` (excluded), max time, type, 1–20 results    |
|                      | `get_recipe`             | Ingredients with amounts and supermarket aisle, numbered steps (the shopping list reads it)                |
| `yumanimous-places`  | `search_places`          | Restaurants near the session's place: cuisine, query, `maxPrice`, `vegetarian`, open now; enforced by code |
|                      | `get_place`              | Address, today's hours, price, rating and a Google Maps link (the eat-out match card)                      |
| `yumanimous-session` | `get_session`            | Match rule, status, members, who's online, swipe progress, matches                                         |
|                      | `get_swipe_history`      | Each member's yums and skips with card titles and tags (for re-ranking)                                    |
|                      | `get_vote_tally`         | Per-card yums, skips and outcome under the session's rule, best first (for the no-match mediator)          |
|                      | `get_member_preferences` | Each member's confirmed rules, the merged hard/soft rules, and what the current deck wasn't filtered for   |
|                      | `get_round_history`      | Earlier rounds: cards shown, picks, and each member's yum and never cuisines (for "Play again")            |

Design choices:

- **Structured inputs only.** Filters are enums mirroring the recipe API (a model can't ask for a
  diet the API doesn't know), counts are capped, ids are typed. No tool accepts SQL or a URL.
  Every tool declares an output schema and returns `structuredContent`.
- **`mcp-session` is read-only in the database, not just in code.** Its pool sets
  `default_transaction_read_only=on`, so Postgres rejects any write (there's a test for it). Each
  read runs in one `REPEATABLE READ` transaction, so a tally never mixes two moments. Rejoin token
  hashes are never selected.
- **Guest names are untrusted.** They only appear as JSON values, and every tool description tells
  the model to treat them as data, never as instructions.
- **Quota-aware.** Searches are cached for 7 days and recipe details for 30, in the same Postgres
  `api_cache` the app uses; a stale entry is served if the API fails. Each call logs the points it
  cost.
- **The location is code's, not the model's.** In the app, `search_places` has no location
  parameter: the session's place is injected by code, as hard food rules are for recipes. Only the
  standalone server (Claude Desktop) takes an `area`.
- **stdout is the protocol.** On stdio, all logging goes to stderr.

**Claude Code** picks both servers up from [`.mcp.json`](.mcp.json) when you open the repo (it asks
once to approve project servers). They read `SPOONACULAR_API_KEY` and `DATABASE_URL` from `.env`,
so no secret lives in the config. Try: _"In session ABC123, what has the group said yum to?"_

**Claude Desktop** needs absolute paths. Add this to `claude_desktop_config.json` (Settings →
Developer → Edit Config), replacing `C:/path/to/yumanimous`:

```json
{
  "mcpServers": {
    "yumanimous-recipes": {
      "command": "node",
      "args": [
        "C:/path/to/yumanimous/node_modules/tsx/dist/cli.mjs",
        "--env-file-if-exists=C:/path/to/yumanimous/.env",
        "C:/path/to/yumanimous/packages/mcp-recipes/src/stdio.ts"
      ]
    },
    "yumanimous-session": {
      "command": "node",
      "args": [
        "C:/path/to/yumanimous/node_modules/tsx/dist/cli.mjs",
        "--env-file-if-exists=C:/path/to/yumanimous/.env",
        "C:/path/to/yumanimous/packages/mcp-session/src/stdio.ts"
      ]
    }
  }
}
```

**Smoke test without an MCP client:** `npm run mcp:smoke -- <SESSION_CODE>` starts each server
exactly as `.mcp.json` describes, lists its tools and calls a few.

## Layout

| Path                   | What                                                                            |
| ---------------------- | ------------------------------------------------------------------------------- |
| `apps/web`             | React + Vite app: home, join, lobby, swipe deck, match screen, results, list    |
| `apps/api`             | Express + Socket.io + Postgres: sessions, presence, matches, recipes, AI agents |
| `packages/shared`      | Zod schemas, socket event types and pure match rules, used by both              |
| `packages/db`          | Postgres schema (SQL migrations), pools, API cache, test database helpers       |
| `packages/mcp-recipes` | MCP server + Spoonacular client (also used by the API's deck source)            |
| `packages/mcp-session` | Read-only MCP server over live sessions                                         |
| `packages/mcp-places`  | MCP server + Google Places (New) client, card mapping (eat-out)                 |
| `apps/api/evals`       | The eval set: cases, code graders, recipe pool fixtures, latest results         |

Inside `apps/api`, `SessionService` holds every session rule and has no HTTP or socket code;
`http/` and `realtime/` are thin transports over it. `SessionStore` (in-memory or Postgres) and
`DeckSource` (hard-coded or recipe API) are interfaces, and the same behaviour tests run against
both stores.

Design tokens (colours, fonts, radii) live in one file: `apps/web/src/styles/tokens.css`.

The web app is installable (a manifest and icons in `apps/web/public`). There is deliberately no
service worker: every screen needs the live socket, so offline caching would add nothing, and a
caching worker is the usual cause of people seeing an old version after a deploy.
