# ADR-016 — Daily recipe roll ("what should I cook today?")

Date: 2026-07-31 · Status: accepted · Supersedes: nothing · Related: ADR-004 (separate master tables), ADR-005 (recipe status), ADR-008 (derive, don't denormalize), ADR-013 (recommended feed), ADR-015 (cart)

## Context

A user who cannot decide what to cook presses one button and gets a random published recipe with a motivational quote. Five presses a day, then the button waits for tomorrow.

Almost none of that sentence is decidable from the sentence itself. Nine questions were settled before any code was written; each one changes either the table or the failure behaviour.

## Decision

### 1. "A day" is a calendar day in Asia/Bangkok

`daily_roll.roll_date` is a `date`, computed app-side by `appToday()` in `src/shared/utils/app-date.ts`, which introduces the repo's first `APP_TIMEZONE` constant.

A rolling 24-hour window was the alternative. It avoids a midnight stampede but cannot answer "when do I get another roll?" without reading the timestamp of the fifth-oldest row, and a user cannot predict it at all. A UTC calendar day was rejected outright: midnight UTC is 07:00 in Bangkok, so the quota would refill mid-morning, which reads as a bug to the only audience this app has.

The column is `mode: "string"` in Drizzle deliberately. A date-only value routed through a JS `Date` becomes a UTC instant, which is the exact ambiguity this decision removes.

Per-user timezones were not considered in scope. If they ever are, `roll_date` stays — only the function computing it changes.

### 2. `daily_roll` is a log, not a counter

One row per roll, never a `used_count` column that gets incremented.

The counter shape is cheaper to write and answers nothing else. The log answers three things with the rows it already has: how many rolls are spent (a `COUNT`), what the user rolled today (the app can be killed and reopened without losing the screen), and which recipes to skip so the same dish is not drawn twice in one day.

Keeping both a log and a counter was rejected for the reason ADR-008 and ADR-015 §3 give: a second copy of a derivable number is a second source of truth, and it starts drifting immediately.

At five rows per user per day, growth is not a concern worth a retention job yet. There is no cron in this system; when the table matters, that is the moment to add one.

### 3. The 5/day cap is a DB invariant, via `roll_seq`

`roll_seq smallint` + `check (roll_seq between 1 and 5)` + `unique (user_id, roll_date, roll_seq)`.

`COUNT` then `INSERT` is two statements. Under READ COMMITTED, two concurrent requests at four rolls both count 4, both insert, and the user gets six. Wrapping it as `insert ... select ... where (select count(*)) < 5` looks like a fix and is not — the subquery reads the same pre-commit snapshot. An advisory lock would work but leaves the invariant in application code, where the next `INSERT` written elsewhere bypasses it.

With `roll_seq` the sixth row is unrepresentable. The whole feature is the cap; if the cap is only as good as the app remembering to check it, there is no feature.

**A 23505 means retry, not "limit reached."** A request that loses the race at count = 2 still has slots 4 and 5 free; answering 429 there would be wrong. `RollService.roll` retries the whole transaction (the tx is aborted once the insert raises, so restarting just the insert is not an option), re-reading the count each attempt, and only returns `429 DAILY_LIMIT_REACHED` when a fresh count actually reads ≥ 5.

### 4. Quotes are their own table

`quote (quote_id, text, author, is_active, …)` — not a sixth master type.

`admin-master` is generic over `name varchar(100) unique` plus an optional icon. A quote is a 500-char line with an optional attribution; forcing it into that shape drops `author` and drags in ADR-003's reactivate-on-duplicate-name rule, which means nothing here. This is ADR-004's separate-tables argument applied again.

Quotes are not tagged by category or mood. Matching the quote to the rolled recipe requires seeding quotes per category and a fallback for every category that has none — a second feature wearing the first one's clothes. The two draws are independent.

No admin CRUD in this scope. `is_active` is there so a bad quote can be retired without a delete, and an admin surface later is additive.

### 5. The pool is every published recipe, drawn uniformly

No affinity weighting, no client filters.

ADR-013 already scores recipes against a per-user affinity profile; that is the `recommended` feed's job. Leaning the "random" pool the same way makes the two features overlap, makes both harder to debug, and gives the user a die that keeps landing on the same six faces. This feature sells luck, not accuracy.

Client-side filters (`?category_id`, `?max_cook_time`) were deferred rather than rejected. They are additive query params later; adding them now would require answering immediately what an empty filtered pool does — error, null, and does it cost a roll — which is three new decisions bought for a feature nobody asked for.

**Within a day, recipes do not repeat.** Today's `recipe_id`s are excluded from the draw (at most four ids, straight off the log). If that empties the pool — fewer published recipes than rolls — the draw falls back to the full pool rather than failing. Excluding across days was rejected: the pool would shrink the more the user engages, and a favourite dish would become unrollable forever.

`order by random() limit 1` picks the id; the card is then hydrated through the shared `cardSelect` projection so the counts, cover URL and `liked_by_me` flags cannot drift from every other list in the API. `TABLESAMPLE` is faster at millions of rows but samples pages, not rows, so the distribution is uneven — revisit above ~100k published recipes.

### 6. An empty pool costs no quota; a missing quote costs nothing at all

The whole draw runs in one transaction: read today's rolls → pick a recipe → pick a quote → insert. `409 NO_RECIPES_AVAILABLE` rolls the transaction back, so a user is never charged for a draw the system could not make. Quota is the price of a result, not of a button press.

Charging first and drawing second would defend against a client that fires and cancels, at the cost of one dropped connection eating a real roll. Not worth it.

If no *quote* is active, the roll still happens and `quote` comes back `null`. The quote is garnish; garnish does not fail the dish. A missing *recipe* is a different case — there is nothing to show — hence the 409.

### 7. `recipe_id` is `on delete set null`, `user_id` cascades, `quote_id` restricts

Recipes are hard-deleted in this codebase (`recipes.repository.ts`), so this is not hypothetical.

Cascading `recipe_id` would delete log rows and thereby **refund spent rolls** — another user deleting their recipe would hand this user a sixth draw, leaking the invariant §3 just established through the back door. `restrict` would block a legitimate delete. `set null` keeps the slot spent and shows the entry recipe-less, the same trade ADR-015 §3 makes for orphaned cart rows: visible without a quantity beats silently gone.

`user_id` cascades — a deleted user's roll history means nothing, matching `recent_search`. `quote_id` restricts, because quotes retire via `is_active` and a hard delete would be a mistake worth blocking.

### 8. History is not re-filtered

`GET /roll/today` hydrates recipes and quotes **without** the `status = 'published'` and `is_active` filters the draw uses.

A recipe unpublished after it was rolled, or a quote retired after it was shown, was still validly shown. Re-applying the draw's filters would make entries vanish from the list while the spent slots still count, so `data.length` would stop matching `used` — a list that contradicts its own counter.

### 9. Three endpoints

`POST /api/v1/roll` (spends a slot), `GET /api/v1/roll/today` (replay, free), `GET /api/v1/roll/quota` (counters only, free).

`POST`, not `GET`, for the draw: it writes and it costs. A `GET` that spends quota gets spent by a prefetch, a proxy, or a retry. `200`, not `201` — the user receives a draw, not a resource with a URL to fetch later.

`429 DAILY_LIMIT_REACHED`, not `403`: the limit is temporary and the code should say so.

`/roll/quota` overlaps `/roll/today`'s counters (product decision 2026-07-31). It exists so a client can render "3 rolls left" without paying to hydrate cards.

## Consequences

- The cap cannot be changed without a migration — `5` lives in the check constraint as well as `DAILY_ROLL_LIMIT`. That is the price of the invariant being real.
- `daily_roll` grows unbounded. Five rows per active user per day; revisit when it is millions.
- `quote.text` has no unique index, so the seed guards on the table being empty rather than on conflict.
- The Bangkok assumption is now load-bearing in one file. Any future per-user-timezone work starts at `app-date.ts` and touches nothing else.
