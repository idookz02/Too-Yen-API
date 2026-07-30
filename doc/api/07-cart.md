# Module 7: Cart

References: ADR-015 | Auth: Bearer on every route | Added 2026-07-30

The shopping cart for what a search turned up missing. The user picks the ingredients they have, searches, finds a recipe they cannot quite cook — these endpoints tell them what is short and collect it, grouped by the recipe it came from.

**No pantry is stored.** "What I have" is passed in per request, the same contract `/search/match` uses. The cart holds what the user chose to buy, nothing else.

**The cart is always the caller's own** — `user_id` comes from the JWT, never from the body or query.

---

## POST /cart/missing

Diff any number of searched recipes against the ingredients the caller has.

```json
{ "recipe_ids": [10, 12], "ingredient_ids": [5, 8] }
```

| Field | Required | Notes |
|---|---|---|
| recipe_ids | yes | 1–50. Send the search results in ranked order — the response keeps that order |
| ingredient_ids | no (default `[]`) | max 200. The same list used to search. Empty = everything is missing |

Recipe ids that do not exist, or are not `published`, are **omitted from `data`** rather than failing the call: a search result can go stale, and answering for a draft would leak its ingredient list.

Response `200`:

```json
{ "data": [
  { "recipe_id": 10, "recipe_name": "ต้มยำกุ้ง",
    "total_count": 6, "have_count": 2, "missing_count": 4,
    "missing": [
      { "ingredient_id": 1, "name": "Lemongrass", "amount": 2, "unit_id": 3, "unit_name": "stalk", "in_cart": false },
      { "ingredient_id": 2, "name": "Galangal", "amount": null, "unit_id": null, "unit_name": null, "in_cart": true }
    ] },
  { "recipe_id": 12, "recipe_name": "ผัดกะเพรา",
    "total_count": 5, "have_count": 3, "missing_count": 2, "missing": [ … ] } ] }
```

`amount`/`unit_*` are `null` when the recipe left them blank — both columns are nullable. `in_cart` says the item is already in this user's cart for this recipe, so the UI can render it as added instead of offering it again.

---

## POST /cart/items

Add missing ingredients, grouped per recipe — recipe A's 1,2 and recipe B's 3,4 in one call.

```json
{ "items": [ { "recipe_id": 10, "ingredient_ids": [1, 2] },
             { "recipe_id": 12, "ingredient_ids": [3, 4] } ] }
```

**Idempotent** — re-adding an existing item counts as `skipped`, not an error.

`400 VALIDATION_ERROR` when:
- a `recipe_id` appears twice in `items` (merge them client-side; ambiguous otherwise)
- a recipe does not exist or is not `published`
- an `ingredient_id` is not part of that recipe — the message names each offending pair

Not validated: whether the item is genuinely missing. The server has no pantry (ADR-015), and a user may want more of something they already own.

Response `200`:

```json
{ "added": 3, "skipped": 1, "total_items": 12 }
```

`total_items` is the cart's whole row count after the write.

---

## GET /cart

The cart grouped by recipe. **Not paginated** — a cart is small.

Query: `?recipe_id=10` (optional) narrows to a single group.

Response `200`:

```json
{ "data": [
  { "recipe_id": 10, "recipe_name": "ต้มยำกุ้ง", "item_count": 2,
    "items": [
      { "ingredient_id": 1, "name": "Lemongrass", "amount": 2, "unit_id": 3, "unit_name": "stalk",
        "created_at": "2026-07-30T10:00:00Z" },
      { "ingredient_id": 9, "name": "Kaffir lime leaf", "amount": null, "unit_id": null, "unit_name": null,
        "created_at": "2026-07-30T10:00:01Z" } ] } ],
  "total_items": 2 }
```

Items are ordered by the recipe's own `sort_order`, with unquantified/orphan rows last, then by name.

**Quantities are joined live from the recipe** (ADR-015) — the cart stores only the three keys, so an author fixing "200 g" to "2 kg" fixes it in every cart. If the author *removes* the ingredient from the recipe, the row stays in the cart with `amount`/`unit_*` as `null`: the user still has to buy it, and silently dropping items from a shopping list is worse than showing one without a quantity.

---

## GET /cart/summary

One shopping list across every recipe in the cart. **Not paginated** — a partial summary is not a summary.

Response `200`:

```json
{ "data": [
  { "ingredient_id": 5, "name": "Shrimp", "recipe_count": 3,
    "quantities": [ { "amount": 200, "unit_id": 7, "unit_name": "g" },
                    { "amount": 2, "unit_id": 11, "unit_name": "ตัว" },
                    { "amount": null, "unit_id": null, "unit_name": null } ] } ],
  "total_ingredients": 1 }
```

**Amounts sum only within an identical unit.** "200 g shrimp" and "2 ตัว shrimp" are not addable, and a line with no amount at all is not addable to anything — it becomes its own `null` entry meaning "also needed, quantity unspecified". No unit conversion is attempted (see ADR-015 §4). `recipe_count` is always meaningful and is the number the UI should lead with.

Sorted by ingredient name.

> Known limitation, shared with search: `Egg`/`Eggs` and `Onion`/`Onions` are duplicate master rows, so two recipes' "egg" can land on different `ingredient_id`s and appear as two entries. The fix is merging the master rows.

---

## DELETE /cart/recipes/{recipeId}/items/{ingredientId}

Remove one ingredient from one recipe's group. `204`, idempotent — `204` even if it was not there.

## DELETE /cart/recipes/{recipeId}

Clear one recipe's whole group. `204`, idempotent.

> There is no "clear the entire cart" endpoint and no checked/bought flag — deleting covers both, and neither was asked for.
