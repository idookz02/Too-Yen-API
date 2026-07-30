# ADR-015 — Cart of missing ingredients

Date: 2026-07-30 · Status: accepted · Supersedes: nothing · Related: ADR-001 (ingredient normalization), ADR-005 (recipe status), ADR-008 (derive, don't denormalize), ADR-009 (media)

## Context

After searching with a list of ingredients they have, a user finds recipes they cannot quite cook. They need to know what is missing, collect those items across several recipes, and take one list to the shop. Five endpoints were asked for: diff, add, read per recipe, read summarised, delete.

Four questions had no obvious answer, and each one changes the table.

## Decision

### 1. No pantry table — "what I have" is passed in per request

`/search/match` already takes `ingredient_ids` as a CSV per call and stores nothing. The diff endpoint does the same: the client sends back the list it searched with.

A `user_pantry` table would have needed its own CRUD surface, and — worse — would make "what am I missing" answer differently over time without the user touching the recipe or the cart. The cart stores what the user *chose to buy*, not a model of their kitchen.

### 2. Composite PK `(user_id, recipe_id, ingredient_id)`, no surrogate id

Every junction table in this schema (`recipe_like`, `recipe_favorite`, `recipe_cook_progress`) is keyed this way. It buys:

- idempotent add via `on conflict do nothing` — the client can re-post a whole recipe's missing list safely
- per-recipe grouping with no extra column
- both read paths as prefix scans of the PK (`user_id`, then `user_id, recipe_id`)

The same ingredient needed by two recipes is **two rows**, deliberately: the grouped view needs them apart, and the summary re-groups them.

The cost is the delete URL: `DELETE /cart/recipes/{recipeId}/items/{ingredientId}` rather than `DELETE /cart/items/{id}`. Accepted — a surrogate id would still have needed a unique index on the same three columns to stop duplicates, so it bought nothing but a shorter URL.

### 3. Amounts are joined live, not snapshotted

`cart_item` stores three keys and `created_at`. `amount`, `unit_id`, ingredient name and recipe name all come from a join at read time.

This follows ADR-008: engagement counts are `COUNT`s, not columns, for the same reason — a copy is a second source of truth that immediately starts drifting. An author fixing "200 g" to "2 kg" should fix it in every cart holding that recipe.

**Orphans stay visible.** If the author later removes the ingredient from the recipe, the `recipe_ingredient` join misses and `amount`/`unit` come back `null`; the row still appears. The alternative — an inner join — makes an item silently disappear from a shopping list, which is worse than showing it without a quantity. No status flag is exposed; `null` amount is the whole signal.

### 4. Quantities do not sum across units

`recipe_ingredient.amount` and `unit_id` are both nullable, and units are free text find-or-created (ADR-007). Recipe A's "200 g shrimp", recipe B's "2 ตัว shrimp" and recipe C's bare "shrimp" cannot be added together.

The summary therefore returns, per ingredient, a **list** of quantities grouped by `(ingredient_id, unit_id)` — summed only inside an identical unit, with rows that have no amount forming their own `{ amount: null, unit: null }` entry. Plus `recipe_count`, which is always meaningful.

Unit conversion (g↔kg, ml↔l) was rejected for this round: it needs master data that does not exist, and "ตัว"/"ถ้วย"/"ช้อนโต๊ะ" — most of the real data — are not convertible at all. A partial conversion table would make the number look authoritative while still being wrong.

### 5. Published-only on write, unfiltered on read

Adding requires the recipe to be `published`. Without that check, `POST /cart/items` on a guessed id would echo back another user's draft ingredient list — the cart endpoints would become a read channel for unpublished recipes.

Reading does **not** re-check status. Once an item is legitimately in the cart, the author unpublishing the recipe must not delete the user's shopping list. Same reasoning as the orphan rule.

`POST /cart/missing` silently omits recipe ids that are not published or do not exist, rather than 404-ing the batch: a search result can go stale between the search and the diff, and one stale id should not fail the other nineteen.

### 6. Ingredients are validated against the recipe on add

Each posted `ingredient_id` must appear in that recipe's `recipe_ingredient`, else `400 VALIDATION_ERROR` naming the pairs. Otherwise a client could attach any ingredient to any recipe group, and the row would be an orphan from birth.

Note what is **not** validated: whether the ingredient is genuinely missing. The pantry is stateless (decision 1), so the server does not know — and a user may well want an ingredient they own but do not have enough of.

## Consequences

- One new table, no triggers, no changes to `recalc_user_tier` — the cart earns no tier points.
- Cart reads are not paginated. A cart is tens of rows, and a paginated summary would report partial totals. Adding `?page&limit` later is additive.
- The known duplicate master rows (`Egg`/`Eggs`, `Onion`/`Onions`, documented in `doc/api/05-search.md`) will not merge in the summary — two recipes' "egg" can land on different `ingredient_id`s. This is the same limitation search already carries; the fix is merging the master rows, not special-casing the cart.
- Not built, deliberately: a checked/bought flag (delete covers it), equipment in the cart (the ask was ingredients), and `DELETE /cart` clearing everything (nobody asked for the button).
