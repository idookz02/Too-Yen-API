# Module 8: Daily Roll

References: ADR-016 | Auth: Bearer on every route | Added 2026-07-31

"What should I cook today?" — one press draws a random published recipe plus a random quote. **Five draws per user per day**, refilling at midnight **Asia/Bangkok**.

**The quota is always the caller's own** — `user_id` comes from the JWT, never from the body or query.

**The cap is enforced by the database**, not by the application counting politely (ADR-016 §3). Two requests racing for the same slot cannot both win; the loser retries against a fresh count.

---

## POST /roll

Draw a recipe and spend one slot.

No request body.

The draw is uniform over `status = 'published'` recipes — no affinity weighting (that is the `recommended` feed's job) and no filters. **Recipes already rolled today are skipped**; if that empties the pool (fewer published recipes than rolls), the draw falls back to the full pool rather than failing.

Response `200`:

```json
{
  "roll_seq": 1,
  "rolled_at": "2026-07-31T04:20:00.000Z",
  "recipe": { "recipe_id": 10, "recipe_name": "ต้มยำกุ้ง", "…": "standard recipe card" },
  "quote": { "quote_id": 3, "text": "ครัวไม่เคยรอใคร คนที่ลงมือก่อนได้กินก่อน", "author": null },
  "rolls_remaining": 4,
  "limit": 5,
  "used": 1,
  "resets_at": "2026-07-31T17:00:00.000Z"
}
```

`200`, not `201` — the response is a draw, not a resource with a URL to fetch later. `recipe` is the same card shape every list in this API returns.

`quote` is `null` when no active quote exists. The quote is garnish; its absence never blocks the draw.

`resets_at` is the next Asia/Bangkok midnight (17:00Z the day before).

| Status | Code | When |
|---|---|---|
| 429 | `DAILY_LIMIT_REACHED` | All 5 slots spent. Temporary — hence 429, not 403 |
| 409 | `NO_RECIPES_AVAILABLE` | Nothing is published. **Costs no quota** — the transaction rolls back |
| 409 | `ROLL_CONFLICT` | Lost the slot race 5 times running. Effectively unreachable; retry the call |

Quota is the price of a result, not of a button press: a failed draw is never charged.

---

## GET /roll/today

Replay every roll spent today, oldest slot first. **Costs no quota.** Use it when the app reopens so the user sees what they already drew.

Response `200`:

```json
{
  "data": [
    { "roll_seq": 1, "rolled_at": "2026-07-31T04:20:00.000Z",
      "recipe": { "recipe_id": 10, "…": "recipe card" },
      "quote": { "quote_id": 3, "text": "…", "author": null } },
    { "roll_seq": 2, "rolled_at": "2026-07-31T06:00:00.000Z",
      "recipe": null,
      "quote": { "quote_id": 7, "text": "…", "author": "สุภาษิตโบราณ" } }
  ],
  "limit": 5,
  "used": 2,
  "rolls_remaining": 3,
  "resets_at": "2026-07-31T17:00:00.000Z"
}
```

Not paginated — the list is at most 5 entries.

**History is not re-filtered** (ADR-016 §8). A recipe unpublished after the roll, or a quote retired after it was shown, still appears: it was validly shown at the time, and dropping it would make `data.length` disagree with `used`.

`recipe` is `null` only when the recipe was **deleted** after the roll. The slot stays spent — a deletion elsewhere never refunds a draw.

---

## GET /roll/quota

The counters alone, without hydrating recipe cards. Same numbers `/roll/today` returns; this exists so a "3 rolls left" badge is cheap.

Response `200`:

```json
{ "limit": 5, "used": 2, "rolls_remaining": 3, "resets_at": "2026-07-31T17:00:00.000Z" }
```

---

## Notes for the client

- Treat `rolls_remaining === 0` as "come back after `resets_at`", not as an error state to retry.
- The day boundary is server-side and Thai-local. A device set to another timezone must still render `resets_at` as given, not recompute it.
- `roll_seq` is the slot number 1–5, not a global id — it is what the cap is built on.
