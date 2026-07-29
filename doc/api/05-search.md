# Module 5: Search

References: home-menu.md M5, advanced-search.md | Auth: Bearer | Searches published posts only

> **Implementation decisions (2026-07-10):** `GET /search/recent` returns the **10 latest** keywords; `q` is trimmed before matching/saving (blank q is not saved); `DELETE /search/recent/{keyword}` is idempotent (204 even if absent); autocomplete `limit` defaults to 10, max 20.
>
> **Amended 2026-07-29 (autocomplete):** `/ingredients`, `/units` and `/equipment` match on **substring** instead of prefix (prefix hits still rank first), and `%`/`_` typed by the user are escaped to literals everywhere a keyword reaches LIKE.
>
> **Amended 2026-07-29:** on `/search/recipes` **every criterion is soft** — nothing is required, one filled-in field is enough to search with, and filling in more never removes results; how well a recipe fits comes back as `match_pct` instead. Supersedes the ALL semantics of ADR-001 and the AND-combination of AC 4.

## GET /search/recipes

Keyword + advanced filters in a single endpoint. **No filter is required and no filter is exclusive** (2026-07-29): send just `q`, or just `skill_level_id`, or just one equipment id — whatever the user actually filled in. Adding a second field never shrinks the result set, it only re-ranks it, so `?q=ต้มยำ&skill_level_id=1` still returns the ต้มยำ recipes that aren't beginner-level — lower down, with a lower `match_pct`.

The only cutoff: a recipe must satisfy **at least one** filled-in criterion (`match_pct > 0`), otherwise searching would return the whole feed. Sending no criteria at all is exactly the feed, with `match_pct: null`.

Query params (all optional):

| Param | Example | Meaning |
|-------|---------|---------|
| q | `tom yum` | keyword — automatically saved to recent searches. **[Expanded 2026-07-10]** matches recipe name, description, **ingredient names, author display name, category/cooking-method/equipment names, and step instructions** (ILIKE substring — FTS can't tokenize Thai). Multi-word: each whitespace-separated token is scored separately (**no longer AND**, 2026-07-29) |
| ingredient_ids | `5,8` | pooled with `equipment_ids` into the single `items` field |
| equipment_ids | `1,4` | pooled with `ingredient_ids` into the single `items` field |
| min_match | `50` | floor on `match_pct` (0–100) |
| max_cook_time | `30` | cook_time_minutes ≤ value (range filter, ADR-011) |
| skill_level_id | `1` | skill level |
| category_id | `3` | category |
| sort | `match` | `match` \| `relevance` \| `newest` \| `most_liked` \| `most_favorited`. Omitted = **match** as soon as any criterion is filled in, **newest** otherwise. `match` tie-breaks on keyword relevance (name > ingredients > author > master names > description > steps) then `published_at` desc |
| page, limit | | same as feed |

**Match percentage — query coverage, one weight per field.** Each *field* the caller filled in counts once, so a ten-item ingredient list can't drown out the keyword:

| Field | Score |
|---|---|
| `q` | matched tokens ÷ tokens typed (`"ต้มยำ กุ้ง"` matching only "กุ้ง" → 50) |
| `items` | (ingredient ids matched + equipment ids matched) ÷ ids sent — **both lists pooled into one field** |
| `skill_level` | 100 or 0 |
| `category` | 100 or 0 |
| `cook_time` | 100 when `cook_time_minutes ≤ max_cook_time`, else 0 (a null cook time scores 0) |

`match_pct` = arithmetic mean of the fields that were filled in, rounded once at the end. Example — `q=tom yum` + 10 `ingredient_ids` + `skill_level_id`, on a recipe matching the whole keyword and 1 ingredient but the wrong skill: `(100 + 10 + 0) / 3` → **37**.

> Note the deliberate contrast with `/search/match` below, which measures **recipe** coverage (matched ÷ what the recipe needs). Filter search asks "how much of my query does this recipe satisfy"; pantry match asks "how much of this recipe can I actually cook".

Response `200`: paginated recipe cards (same shape as 03-recipes), each extended with:

```json
{ "criteria_match": { "q": 100, "items": 10, "skill_level": 0, "category": null, "cook_time": null },
  "ingredient_match": { "matched": 1, "total": 10, "pct": 10 },
  "equipment_match": null,
  "match_pct": 37 }
```

`criteria_match` explains *why* a card is in the results (and which box it missed) — each field is `null` when the caller left it blank. `ingredient_match` / `equipment_match` break the `items` field down per list, `null` when that list wasn't sent. `match_pct` is `null` only when no criterion was sent at all. No matches still returns `data: []` so the frontend shows the no-result message (AC 6).

## GET /search/match — pantry match (added 2026-07-10)

Rank published recipes by how much of each recipe the caller's items cover — "what can I cook with what I have". At least one of the two lists is required (`400 VALIDATION_ERROR` otherwise).

Query params: `ingredient_ids` (CSV), `equipment_ids` (CSV), `min_match` (0–100 floor on the overall pct), `page`, `limit`
Narrowing criteria (**added 2026-07-29**): `q`, `max_cook_time`, `skill_level_id`, `category_id`

- % per dimension = matched ÷ the **recipe's** total (a recipe needing 5 ingredients where you have 4 → 80%)
- `match_pct` = average of the provided dimensions; results need ≥ 1 matched item, sorted `match_pct` desc then newest
- the narrowing criteria are **hard filters** — they shrink the result set and never move `match_pct`. `q` matches with a hard AND (every token must hit, across the same surfaces as filter search); the three ids are equality / ceiling. Deliberate mirror image of `/search/recipes`, where the same criteria are *soft* and *scored*: pantry match's number has to keep meaning "how much of this recipe can I cook", so folding a skill-level hit into it would corrupt the one thing the endpoint is for
- the two pantry lists stay required — `?q=` alone is still `400 VALIDATION_ERROR`, and a `q` sent here is **not** saved to recent searches (that is filter search's behaviour)

Response `200`: recipe cards (03-recipes shape) each extended with:

```json
{ "ingredient_match": { "matched": 4, "total": 5, "pct": 80 },
  "equipment_match": { "matched": 1, "total": 2, "pct": 50 },
  "match_pct": 65 }
```

`ingredient_match` / `equipment_match` is `null` when that list wasn't provided.

## POST /search/by-image — photo search (added 2026-07-10, multi-image 2026-07-29)

One-shot: upload 1–5 food photos, get matching recipes. `multipart/form-data`; the field stays **`image`** and simply repeats once per photo (a lone file still works unchanged, so existing clients are unaffected). Every photo is validated and compressed server-side *before* the vision call, so a bad one costs nothing. GPT-4o-mini identifies what is in them (Thai/English); the results feed the existing search.

**One photo — dish mode** (unchanged):

- **dish recognized** → keyword search on the dish name, relevance-ranked → cards tagged `matched_by: "dish"`. This one call keeps the pre-2026-07-29 **hard AND** on the keyword (every token must match): a photo search has to find *that dish*, not every recipe sharing a word with its name — which is also what keeps `match_pct: 100` on these cards honest
- **detected ingredients/equipment that exist in our `ingredient` / `master_equipment` tables** → pantry match on both dimensions → cards tagged `matched_by: "ingredients"`
- merged (keyword first, deduped), max 20

**2–5 photos — basket mode** (added 2026-07-29). The photos are read as *separate things the user has*, not as several angles of one dish:

- `dish_name` is always `null` and the keyword half never runs, so every card is `matched_by: "ingredients"`
- the model is told to report **only what is visible** — no inferring "this dish usually contains coconut milk". The answer drives a pantry match, so crediting the user with food that isn't in frame would inflate `match_pct` with things they don't have
- caps rise with the basket: 25 ingredients / 10 equipment (vs 12 / 6 for one photo)
- both rules are re-enforced when parsing the reply, so a model that ignores the prompt still cannot produce a dish card

**Errors and cost.** A photo that cannot be processed fails the **whole** request with `400`, naming its position (`"Image 2 of 3 could not be processed: …"`) — partial success would silently drop a photo the caller chose. Rate limiting bills **per photo**, not per call (5/min per IP via `RATE_LIMIT_IMAGE_SEARCH_MAX`), so one 5-photo request spends the whole minute's budget; accepting 5 images under a per-request limit would have quintupled the spend the limit exists to cap.

### Resolving detected names to master rows (amended 2026-07-29)

Both modes map detected names onto master data the same way. The whole active table is read once (`is_active = true`, per ADR-003) and matched in memory — 77 ingredients / 24 equipment, against up to ~48 sequential queries before.

1. **Normalised exact, returning every row that matches.** Case, spacing, punctuation and a trailing plural are stripped. `egg` = `Egg` = `Eggs`, so a photo of eggs resolves to **both** master rows — the live table really does carry `Egg` *and* `Eggs`, and likewise `Onion` / `Onions`
2. **Reverse containment at word boundaries**, only when step 1 finds nothing: the master name must appear as a run of whole words inside the detected name, longest wins. `"Chicken Egg"` → `Egg`, `"Ground Black Pepper"` → `Black Pepper`, `"Brown Rice"` → `Rice` (not `Ice`)

What it deliberately does **not** do is the old `ILIKE %term%`, which asked whether the *master* name contains the detected one: that turned `Rice` into `Rice Noodles` + `Sushi Rice`, and `Milk` into `Coconut milk` + `Buttermilk`, padding the pantry-match numerator with unrelated ingredients. Both the `th` and `en` name are tried (English first); master data is English-only today, so the Thai half currently never hits.

`ingredients_matched` / `equipment_matched` keep their flat shape — one entry per matched row, deduped by id — so a single detection can now contribute several entries.

> The `Egg`/`Eggs` and `Onion`/`Onions` pairs are duplicate master rows. Matching both is a workaround, not a fix; the rows should be merged.

**Cards use the exact `/search/match` shape** (aligned 2026-07-10 so the UI reuses one component): every card carries `ingredient_match` and `equipment_match` (nullable — null when that dimension had nothing to match) plus an overall `match_pct` — a dish-name hit has both nulls and `match_pct: 100`; a pantry hit has `match_pct` = average of the dimensions that ran. `matched_by` is an additive extra.

```json
{ "analysis": {
    "dish_name": { "th": "ต้มยำกุ้ง", "en": "Tom Yum Goong" },
    "ingredients_detected": [ { "th": "กุ้ง", "en": "Shrimp" } ],
    "ingredients_matched": [ { "ingredient_id": 5, "name": "Shrimp" } ],
    "equipment_detected": [ { "th": "หม้อ", "en": "Pot" } ],
    "equipment_matched": [ { "equipment_id": 1, "name": "Pot" } ] },
  "data": [
    { "recipe_id": 10, "matched_by": "dish",
      "ingredient_match": null, "equipment_match": null, "match_pct": 100 },
    { "recipe_id": 12, "matched_by": "ingredients",
      "ingredient_match": { "matched": 1, "total": 4, "pct": 25 },
      "equipment_match": { "matched": 1, "total": 2, "pct": 50 }, "match_pct": 38 } ] }
```

Ops notes: requires `OPENAI_API_KEY` (absent → `503 FEATURE_DISABLED`); upstream failure → `502 VISION_API_ERROR`; rate-limited **5/min per IP** (`RATE_LIMIT_IMAGE_SEARCH_MAX`) since every call has a real per-request cost.

## Recent searches (AC M5-2/3/4)

- **GET /search/recent** → `200 { "keywords": [ { "keyword": "tom yum", "searched_at": "..." } ] }` — latest first
- **DELETE /search/recent/{keyword}** → `204` — removes one keyword

## Autocomplete (form inputs + filters)

- **GET /ingredients?q=shr&limit=10** → `200 { "data": [ { "ingredient_id": 5, "name": "Shrimp" } ] }`
- **GET /units?q=tb&limit=10** → `200 { "data": [ { "unit_id": 2, "name": "tbsp" } ] }`
- **GET /equipment?q=an&limit=10** → `200 { "data": [ { "equipment_id": 3, "name": "Pan" }, { "equipment_id": 8, "name": "Frying Pan" } ] }`

Matching (**amended 2026-07-29** — was prefix-only): case-insensitive **substring** ILIKE on active names (`is_active = true`, soft-deleted hidden), so `?q=an` reaches "Frying Pan" and "Saucepan", not just names starting with "an". Names that *do* start with `q` are listed first, then the rest, each group A→Z — `?q=pa` → `Pan, Frying Pan, Saucepan, Spatula`.

`%` and `_` typed into `q` are matched **literally** (escaped before hitting LIKE), so `?q=%` returns nothing rather than every row. `limit` defaults to 10, max 20; a blank/omitted `q` returns the first `limit` names A→Z.

> Not indexed: `%q%` can't use a btree index, but these tables are tiny (77 ingredients / 20 units / 24 equipment as of 2026-07-29) so a seq scan wins. Revisit with a `pg_trgm` GIN index if they reach the tens of thousands.
