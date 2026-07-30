import { t } from "elysia";
import { PaginationQueryDTO } from "../../../shared/utils/pagination";
import { RECIPE_SORTS, RecipeCardDTO } from "../../recipes/dto/recipes.dto";

// ============================================================================
// Request DTOs (doc/api/05-search.md)
// ============================================================================

const CSV_IDS = "^\\d+(,\\d+)*$";

export const SearchQueryDTO = t.Composite([
  PaginationQueryDTO,
  t.Object({
    // every criterion below is optional AND soft — one of them is enough to
    // search with, and adding more never removes results (amended 2026-07-29)
    q: t.Optional(
      t.String({ description: "Keyword — scored as matched tokens ÷ tokens typed" }),
    ),
    ingredient_ids: t.Optional(
      t.String({
        pattern: CSV_IDS,
        description: "CSV — pooled with equipment_ids into the `items` field",
        examples: ["5,8"],
      }),
    ),
    equipment_ids: t.Optional(
      t.String({
        pattern: CSV_IDS,
        description: "CSV — pooled with ingredient_ids into the `items` field",
        examples: ["1,4"],
      }),
    ),
    min_match: t.Optional(
      t.Numeric({ minimum: 0, maximum: 100, description: "match_pct floor" }),
    ),
    max_cook_time: t.Optional(t.Numeric({ minimum: 1 })),
    skill_level_id: t.Optional(t.Numeric({ minimum: 1 })),
    category_id: t.Optional(t.Numeric({ minimum: 1 })),
    // no schema default on purpose — omitted sort means "match when any
    // criterion is filled in, newest otherwise" (2026-07-29)
    sort: t.Optional(
      t.Union([
        ...RECIPE_SORTS.map((s) => t.Literal(s)),
        t.Literal("relevance"),
        t.Literal("match"),
      ]),
    ),
  }),
]);
export type SearchQueryInput = typeof SearchQueryDTO.static;

/** GET /search/match — pantry match (decision 2026-07-10). ≥1 of the two lists required. */
export const MatchQueryDTO = t.Composite([
  PaginationQueryDTO,
  t.Object({
    ingredient_ids: t.Optional(
      t.String({ pattern: CSV_IDS, description: "CSV — ingredients I have", examples: ["5,8,12"] }),
    ),
    equipment_ids: t.Optional(
      t.String({ pattern: CSV_IDS, description: "CSV — equipment I have", examples: ["1,4"] }),
    ),
    min_match: t.Optional(
      t.Numeric({ minimum: 0, maximum: 100, description: "Overall match_pct floor" }),
    ),
    // narrowing criteria (added 2026-07-29) — HARD filters, unlike the soft ones
    // on /search/recipes: they shrink the result set, they never move match_pct,
    // which stays pure recipe coverage of the two pantry lists
    q: t.Optional(
      t.String({
        description: "Keyword — every token must match (hard AND). Does not affect match_pct.",
      }),
    ),
    max_cook_time: t.Optional(t.Numeric({ minimum: 1 })),
    skill_level_id: t.Optional(t.Numeric({ minimum: 1 })),
    category_id: t.Optional(t.Numeric({ minimum: 1 })),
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
      "1 photo → dish recognition + pantry match. 2–5 photos → treated as one " +
      "basket of separate items: no dish, only what is visible.",
  }),
});

const BilingualName = t.Object({ th: t.String(), en: t.String() });

export const ByImageResponseDTO = t.Object({
  analysis: t.Object({
    dish_name: t.Union([BilingualName, t.Null()]),
    ingredients_detected: t.Array(BilingualName),
    ingredients_matched: t.Array(
      t.Object({ ingredient_id: t.Number(), name: t.String() }),
    ),
    equipment_detected: t.Array(BilingualName),
    equipment_matched: t.Array(
      t.Object({ equipment_id: t.Number(), name: t.String() }),
    ),
  }),
  // cards use the SAME shape as /search/match so the UI can reuse one
  // component (decision 2026-07-10): ingredient_match / equipment_match are
  // always present (null when not applicable) and every card has match_pct —
  // 100 for dish-name hits, the ingredient pct otherwise. matched_by is an
  // additive extra telling the UI why the card is here.
  data: t.Array(
    t.Composite([
      RecipeCardDTO,
      t.Object({
        ingredient_match: t.Union([
          t.Object({ matched: t.Number(), total: t.Number(), pct: t.Number() }),
          t.Null(),
        ]),
        equipment_match: t.Union([
          t.Object({ matched: t.Number(), total: t.Number(), pct: t.Number() }),
          t.Null(),
        ]),
        match_pct: t.Number(),
        matched_by: t.Union([t.Literal("dish"), t.Literal("ingredients")]),
      }),
    ]),
  ),
});

export const RecentKeywordParams = t.Object({ keyword: t.String({ minLength: 1 }) });

export const AutocompleteQueryDTO = t.Object({
  q: t.Optional(
    t.String({
      description:
        "Prefix to match against name (case-insensitive, trimmed). Blank/omitted returns the first `limit` entries ordered by name.",
      examples: ["shr"],
    }),
  ),
  limit: t.Optional(
    t.Numeric({
      minimum: 1,
      description: "Max rows. Default 10, clamped to 20.",
      examples: [10],
    }),
  ),
});

// ============================================================================
// Response DTOs
// ============================================================================

const MatchStatDTO = t.Object({
  matched: t.Number({ description: "Items of the recipe I have" }),
  total: t.Number({ description: "Items the recipe needs" }),
  pct: t.Number({ description: "matched / total × 100, rounded" }),
});

/** /search/recipes measures coverage of the QUERY, not of the recipe. */
const QueryMatchStatDTO = t.Object({
  matched: t.Number({ description: "Ids I asked for that this recipe has" }),
  total: t.Number({ description: "Ids I sent in this dimension" }),
  pct: t.Number({ description: "matched / total × 100, rounded" }),
});

const NullablePct = t.Union([t.Number(), t.Null()]);

/** Per-field score, 0–100 — null for a field the caller left blank. */
const CriteriaMatchDTO = t.Object(
  {
    q: NullablePct,
    items: NullablePct,
    skill_level: NullablePct,
    category: NullablePct,
    cook_time: NullablePct,
  },
  {
    description:
      "Why this recipe is in the results. `items` pools ingredient_ids + equipment_ids " +
      "into one field so a long ingredient list cannot outweigh q.",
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
            "Arithmetic mean of the criteria_match fields that are not null. " +
            "null when no criterion was sent at all.",
        }),
      }),
    ]),
  ),
  pagination: t.Object({
    page: t.Number(),
    limit: t.Number(),
    total: t.Number(),
    total_pages: t.Number(),
  }),
});

export const MatchResponseDTO = t.Object({
  data: t.Array(
    t.Composite([
      RecipeCardDTO,
      t.Object({
        ingredient_match: t.Union([MatchStatDTO, t.Null()]),
        equipment_match: t.Union([MatchStatDTO, t.Null()]),
        match_pct: t.Number({
          description: "Average of the provided dimensions' pct",
        }),
      }),
    ]),
  ),
  pagination: t.Object({
    page: t.Number(),
    limit: t.Number(),
    total: t.Number(),
    total_pages: t.Number(),
  }),
});

export const RecentSearchResponseDTO = t.Object({
  keywords: t.Array(
    t.Object({
      keyword: t.String(),
      searched_at: t.String({ format: "date-time" }),
    }),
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
