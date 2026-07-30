import { t } from "elysia";
import { PaginationMetaDTO, PaginationQueryDTO } from "../../../shared/utils/pagination";
import { RECIPE_SORTS, RecipeCardDTO } from "../../recipes/dto/recipes.dto";

// ============================================================================
// Request DTOs (doc/api/05-search.md)
// ============================================================================

const CSV_IDS = "^\\d+(,\\d+)*$";

/**
 * Recipe coverage — "how much of this dish can I cook". Used by /search/match
 * and /search/by-image.
 * ⚠ `total` is NOT the same number as on /search/recipes — see QueryMatchStatDTO.
 */
const MatchStatDTO = t.Object(
  {
    matched: t.Number({
      description: "Of what the recipe needs, how much the user has.",
      examples: [4],
    }),
    total: t.Number({
      description: "**What the RECIPE needs** — not how many ids were sent.",
      examples: [5],
    }),
    pct: t.Number({ description: "matched ÷ total × 100, rounded.", examples: [80] }),
  },
  { description: "Recipe coverage. null when that list was not sent at all." },
);

export const SearchQueryDTO = t.Composite([
  PaginationQueryDTO,
  t.Object({
    // every criterion below is optional AND soft — one of them is enough to
    // search with, and adding more never removes results (amended 2026-07-29)
    q: t.Optional(
      t.String({
        description:
          "Keyword. Matches recipe name, description, ingredient names, author name, " +
          "category/method/equipment names and step text (substring, so Thai works). " +
          "Multi-word: each word is scored separately — **not** an AND, so 'ต้มยำ กุ้ง' " +
          "still returns recipes matching only one of them, lower down. Saved to the " +
          "user's recent searches automatically.",
        examples: ["ต้มยำ"],
      }),
    ),
    ingredient_ids: t.Optional(
      t.String({
        pattern: CSV_IDS,
        description:
          "CSV of ingredient ids the user ticked. Pooled with equipment_ids into ONE " +
          "`items` score, so a 10-item list cannot outweigh the keyword.",
        examples: ["5,8"],
      }),
    ),
    equipment_ids: t.Optional(
      t.String({
        pattern: CSV_IDS,
        description: "CSV of equipment ids. Pooled with ingredient_ids into the `items` score.",
        examples: ["1,4"],
      }),
    ),
    min_match: t.Optional(
      t.Numeric({
        minimum: 0,
        maximum: 100,
        description: "Hide cards below this match_pct (0–100). Omit to show everything scoring > 0.",
        examples: [50],
      }),
    ),
    max_cook_time: t.Optional(
      t.Numeric({
        minimum: 1,
        description:
          "Minutes. **Soft** here: a slower recipe still appears, it just scores 0 on this " +
          "field. A recipe with no cook time set also scores 0.",
        examples: [30],
      }),
    ),
    skill_level_id: t.Optional(
      t.Numeric({
        minimum: 1,
        description: "Soft — a different skill level still appears, scoring 0 on this field.",
        examples: [1],
      }),
    ),
    category_id: t.Optional(
      t.Numeric({ minimum: 1, description: "Soft, same as skill_level_id.", examples: [3] }),
    ),
    // no schema default on purpose — omitted sort means "match when any
    // criterion is filled in, newest otherwise" (2026-07-29)
    sort: t.Optional(
      t.Union(
        [
          ...RECIPE_SORTS.map((s) => t.Literal(s)),
          t.Literal("relevance"),
          t.Literal("match"),
        ],
        {
          description:
            "`match` · `relevance` · `newest` · `most_liked` · `most_favorited`. " +
            "**Omit it** and the server picks: `match` as soon as any criterion is filled " +
            "in, `newest` when the form is empty — which is usually what the UI wants.",
          examples: ["match"],
        },
      ),
    ),
  }),
]);
export type SearchQueryInput = typeof SearchQueryDTO.static;

/** GET /search/match — pantry match (decision 2026-07-10). ≥1 of the two lists required. */
export const MatchQueryDTO = t.Composite([
  PaginationQueryDTO,
  t.Object({
    ingredient_ids: t.Optional(
      t.String({
        pattern: CSV_IDS,
        description:
          "CSV of ingredients the user has. **At least one of ingredient_ids / " +
          "equipment_ids is required** — sending neither is a 400, even though both are " +
          "optional in the schema.",
        examples: ["5,8,12"],
      }),
    ),
    equipment_ids: t.Optional(
      t.String({
        pattern: CSV_IDS,
        description: "CSV of equipment the user has. See the note on ingredient_ids.",
        examples: ["1,4"],
      }),
    ),
    min_match: t.Optional(
      t.Numeric({
        minimum: 0,
        maximum: 100,
        description: "Hide recipes the user can cook less than this much of (0–100).",
        examples: [60],
      }),
    ),
    // narrowing criteria (added 2026-07-29) — HARD filters, unlike the soft ones
    // on /search/recipes: they shrink the result set, they never move match_pct,
    // which stays pure recipe coverage of the two pantry lists
    q: t.Optional(
      t.String({
        description:
          "**Hard filter** — every token must match, and non-matching recipes are removed " +
          "rather than ranked lower (the opposite of /search/recipes). Never moves " +
          "match_pct. Not saved to recent searches — only /search/recipes does that.",
        examples: ["ต้มยำ"],
      }),
    ),
    max_cook_time: t.Optional(
      t.Numeric({
        minimum: 1,
        description: "**Hard** ceiling in minutes — slower recipes are removed from the results.",
        examples: [30],
      }),
    ),
    skill_level_id: t.Optional(
      t.Numeric({ minimum: 1, description: "**Hard** equality filter.", examples: [1] }),
    ),
    category_id: t.Optional(
      t.Numeric({ minimum: 1, description: "**Hard** equality filter.", examples: [3] }),
    ),
  }),
]);
export type MatchQueryInput = typeof MatchQueryDTO.static;

/** Photos per call (decision 2026-07-29) — also the per-IP minute budget. */
export const IMAGE_SEARCH_MAX_FILES = 5;

/**
 * POST /search/by-image — 1–5 food photos (decision 2026-07-10, multi added
 * 2026-07-29). The field stays `image`: t.Files decodes a lone file into a
 * one-element array, so existing single-image clients are unaffected and
 * multiple photos are just repeated `image` parts.
 */
export const ByImageBodyDTO = t.Object({
  image: t.Files({
    type: "image",
    minItems: 1,
    maxItems: IMAGE_SEARCH_MAX_FILES,
    description:
      "**Repeat this same field name once per photo** (image, image, image…) — 1 to 5. " +
      "1 photo = dish mode: the dish is recognised and keyword-searched, plus a pantry " +
      "match on what is visible. 2–5 photos = basket mode: they are read as separate " +
      "things the user has, so no dish is returned. One unreadable photo fails the " +
      "whole request with a 400 naming its position. Rate limiting bills **per photo** " +
      "(5/min per IP), so one 5-photo call spends the whole minute's budget.",
  }),
});

const BilingualName = t.Object({
  th: t.String({ examples: ["กุ้ง"] }),
  en: t.String({ examples: ["Shrimp"] }),
});

export const ByImageResponseDTO = t.Object({
  analysis: t.Object(
    {
      dish_name: t.Union([BilingualName, t.Null()], {
        description:
          "The recognised dish. **Always null with 2–5 photos** (basket mode never " +
          "guesses a dish), and null with one photo the model could not name.",
      }),
      ingredients_detected: t.Array(BilingualName, {
        description: "What the model saw — show this back so the user can tell it misread something.",
      }),
      ingredients_matched: t.Array(
        t.Object({ ingredient_id: t.Number({ examples: [5] }), name: t.String({ examples: ["Shrimp"] }) }),
        {
          description:
            "Detections resolved to real master rows — these ids drove the search and are " +
            "what to prefill the ingredient filter with. One detection can produce several " +
            "entries (the master table really does carry both `Egg` and `Eggs`).",
        },
      ),
      equipment_detected: t.Array(BilingualName),
      equipment_matched: t.Array(
        t.Object({ equipment_id: t.Number({ examples: [1] }), name: t.String({ examples: ["Pot"] }) }),
      ),
    },
    { description: "What the vision model saw, and how it mapped onto our master data." },
  ),
  // cards use the SAME shape as /search/match so the UI can reuse one
  // component (decision 2026-07-10): ingredient_match / equipment_match are
  // always present (null when not applicable) and every card has match_pct —
  // 100 for dish-name hits, the ingredient pct otherwise. matched_by is an
  // additive extra telling the UI why the card is here.
  data: t.Array(
    t.Composite([
      RecipeCardDTO,
      t.Object({
        ingredient_match: t.Union([MatchStatDTO, t.Null()], {
          description: "Recipe coverage, same meaning as /search/match. null on a dish-name card.",
        }),
        equipment_match: t.Union([MatchStatDTO, t.Null()], {
          description: "null on a dish-name card, or when nothing was detected.",
        }),
        match_pct: t.Number({
          description:
            "100 on a dish-name card, otherwise the average of the dimensions that ran.",
          examples: [100],
        }),
        matched_by: t.Union([t.Literal("dish"), t.Literal("ingredients")], {
          description:
            "Why this card is here — `dish` (the photo's dish name matched, both *_match " +
            "are null) or `ingredients` (pantry match). Dish cards come first. Use it for " +
            "a section header; the card shape is otherwise identical to /search/match.",
          examples: ["dish"],
        }),
      }),
    ]),
    {
      description:
        "Max 20 cards, dish hits first then pantry hits, deduped by recipe_id.",
    },
  ),
});

export const RecentKeywordParams = t.Object({
  keyword: t.String({
    minLength: 1,
    description: "URL-encode it — keywords contain spaces and Thai. Deleting is idempotent (204).",
    examples: ["ต้มยำ"],
  }),
});

export const AutocompleteQueryDTO = t.Object({
  q: t.Optional(
    t.String({
      description:
        "**Substring** match on the name, case-insensitive and trimmed (changed from " +
        "prefix-only on 2026-07-29) — `?q=an` reaches 'Frying Pan' and 'Saucepan'. Names " +
        "that actually start with `q` are listed first, then the rest, each group A→Z. " +
        "`%` and `_` are matched literally, so `?q=%` returns nothing rather than " +
        "everything. Blank/omitted returns the first `limit` names A→Z. Soft-deleted " +
        "entries are never returned.",
      examples: ["shr"],
    }),
  ),
  limit: t.Optional(
    t.Numeric({
      minimum: 1,
      description: "Max rows. Default 10, values above 20 are clamped to 20.",
      examples: [10],
    }),
  ),
});

// ============================================================================
// Response DTOs
// ============================================================================

/** /search/recipes measures coverage of the QUERY, not of the recipe. */
const QueryMatchStatDTO = t.Object(
  {
    matched: t.Number({ description: "Of the ids the caller sent, how many this recipe has.", examples: [1] }),
    total: t.Number({
      description:
        "**How many ids the CALLER SENT** — the opposite denominator from the identically " +
        "named field on /search/match and /search/by-image. Same field name, different " +
        "question; do not share a formatter between the two screens.",
      examples: [10],
    }),
    pct: t.Number({ description: "matched ÷ total × 100, rounded.", examples: [10] }),
  },
  {
    description:
      "Query coverage — 'how much of what I asked for does this recipe satisfy'. null " +
      "when that list was not sent.",
  },
);

/** 0–100, or null when the caller left that box blank. */
const NullablePct = (description: string, example: number | null = null) =>
  t.Union([t.Number(), t.Null()], { description, examples: [example] });

const CriteriaMatchDTO = t.Object(
  {
    q: NullablePct("Matched keyword tokens ÷ tokens typed.", 100),
    items: NullablePct("(ingredient ids matched + equipment ids matched) ÷ ids sent.", 10),
    skill_level: NullablePct("100 or 0.", 0),
    category: NullablePct("100 or 0."),
    cook_time: NullablePct("100 when cook_time_minutes ≤ max_cook_time, else 0 (null time → 0)."),
  },
  {
    description:
      "Why this recipe is in the results — one score per FILTER BOX, so a ten-item " +
      "ingredient list cannot outweigh the keyword. **null means the user left that box " +
      "blank; 0 means they filled it in and this recipe missed** — that distinction is " +
      "what lets the UI grey out the criteria the card failed instead of all of them.",
  },
);

export const SearchResponseDTO = t.Object({
  data: t.Array(
    t.Composite([
      RecipeCardDTO,
      t.Object({
        criteria_match: CriteriaMatchDTO,
        ingredient_match: t.Union([QueryMatchStatDTO, t.Null()]),
        equipment_match: t.Union([QueryMatchStatDTO, t.Null()]),
        match_pct: t.Union([t.Number(), t.Null()], {
          description:
            "Mean of the non-null criteria_match fields, rounded once at the end — the " +
            "'% match' badge. **null only when the caller sent no criteria at all** " +
            "(then the endpoint is just the feed), so hide the badge on null.",
          examples: [37],
        }),
      }),
    ]),
  ),
  pagination: PaginationMetaDTO,
});

export const MatchResponseDTO = t.Object({
  data: t.Array(
    t.Composite([
      RecipeCardDTO,
      t.Object({
        ingredient_match: t.Union([MatchStatDTO, t.Null()], {
          description: "null when ingredient_ids was not sent.",
        }),
        equipment_match: t.Union([MatchStatDTO, t.Null()], {
          description: "null when equipment_ids was not sent.",
        }),
        match_pct: t.Number({
          description:
            "Average of the dimensions that ran — 'how much of this dish I can cook'. " +
            "Never null here (at least one list is required), and the narrowing filters " +
            "(q, cook time, skill, category) deliberately do not move it.",
          examples: [65],
        }),
      }),
    ]),
  ),
  pagination: PaginationMetaDTO,
});

export const RecentSearchResponseDTO = t.Object({
  keywords: t.Array(
    t.Object({
      keyword: t.String({ examples: ["ต้มยำ"] }),
      searched_at: t.String({ format: "date-time", examples: ["2026-07-30T09:00:00.000Z"] }),
    }),
    {
      description:
        "The 10 most recent keywords, newest first. Only /search/recipes writes here — " +
        "a `q` sent to /search/match is not recorded.",
    },
  ),
});

export const IngredientAutocompleteDTO = t.Object(
  {
    data: t.Array(
      t.Object({
        ingredient_id: t.Number({ examples: [5] }),
        name: t.String({ examples: ["Shrimp"] }),
      }),
    ),
  },
  { description: "Active ingredient matches, ordered by name" },
);

export const UnitAutocompleteDTO = t.Object(
  {
    data: t.Array(
      t.Object({
        unit_id: t.Number({ examples: [2] }),
        name: t.String({ examples: ["tbsp"] }),
      }),
    ),
  },
  { description: "Active unit matches, ordered by name" },
);

export const EquipmentAutocompleteDTO = t.Object(
  {
    data: t.Array(
      t.Object({
        equipment_id: t.Number({ examples: [7] }),
        name: t.String({ examples: ["Wok"] }),
      }),
    ),
  },
  { description: "Active equipment matches, ordered by name" },
);
