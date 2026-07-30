import { Elysia, t } from "elysia";
import { authPlugin } from "../../shared/plugins/auth.plugin";
import { rateLimit } from "../../shared/plugins/rate-limit.plugin";
import { searchService } from "./services/search.service";
import {
  AutocompleteQueryDTO,
  ByImageBodyDTO,
  ByImageResponseDTO,
  IMAGE_SEARCH_MAX_FILES,
  EquipmentAutocompleteDTO,
  IngredientAutocompleteDTO,
  MatchQueryDTO,
  MatchResponseDTO,
  RecentKeywordParams,
  RecentSearchResponseDTO,
  SearchQueryDTO,
  SearchResponseDTO,
  UnitAutocompleteDTO,
} from "./dto/search.dto";

/**
 * POST /search/by-image lives on its own instance so the rate limit applies
 * to it alone — every call costs real money (GPT-4o-mini).
 */
export const imageSearchController = new Elysia()
  .use(
    rateLimit({
      name: "image-search",
      // Must be >= IMAGE_SEARCH_MAX_FILES, otherwise a request the DTO happily
      // accepts can never fit in the window and 429s forever — hence the floor.
      max: Math.max(
        IMAGE_SEARCH_MAX_FILES,
        Number(process.env.RATE_LIMIT_IMAGE_SEARCH_MAX ?? IMAGE_SEARCH_MAX_FILES),
      ),
      // billed per photo, not per call (2026-07-29) — otherwise accepting 5
      // images per request would quietly 5x the spend the limit is guarding
      cost: (body) => (body as { image?: File[] } | null)?.image?.length ?? 1,
    }),
  )
  .use(authPlugin)
  .post(
    "/search/by-image",
    ({ body, currentUser }) => searchService.searchByImage(body.image, currentUser),
    {
      body: ByImageBodyDTO,
      response: { 200: ByImageResponseDTO },
      detail: {
        tags: ["Search"],
        summary: "Search recipes from food photos",
        description:
          "One-shot: GPT-4o-mini identifies what is in the photos, then searches. " +
          "**One photo** — dish-name keyword hits first (relevance, match_pct 100), then " +
          "pantry matches on the detected ingredients. **2–5 photos** (added 2026-07-29) — " +
          "one basket of separate items: dish_name is null, the model reports only what it " +
          "can actually see, and every card comes from the pantry match. Send several " +
          "photos as repeated `image` parts. Detected names resolve to master rows by " +
          "normalized name, so one name can match several rows (\"egg\" → Egg and Eggs). " +
          "Rate-limited **per photo**, 5/min per IP, so one 5-photo call spends the budget. " +
          "A photo that cannot be processed fails the whole request with 400 naming its " +
          "position. 503 FEATURE_DISABLED without OPENAI_API_KEY; 502 VISION_API_ERROR on " +
          "upstream failures.",
      },
    },
  );

/** Module 5 — Search (doc/api/05-search.md). Bearer on all routes; published posts only. */
export const searchController = new Elysia()
  .use(authPlugin)

  // GET /search/recipes — keyword + advanced filters in one endpoint
  .get(
    "/search/recipes",
    ({ query, currentUser }) => searchService.search(query, currentUser),
    {
      query: SearchQueryDTO,
      response: { 200: SearchResponseDTO },
      detail: {
        tags: ["Search"],
        summary: "Search recipes",
        description:
          "Every criterion is optional AND soft (amended 2026-07-29): fill in just a keyword, " +
          "or just a skill level, or just an equipment id — adding more never removes results, " +
          "it only moves the percentage. A recipe needs to satisfy at least one filled-in " +
          "criterion (match_pct > 0). Scoring is query coverage, one weight per FIELD filled " +
          "in: q = matched tokens ÷ tokens typed, items = (ingredient + equipment ids matched) " +
          "÷ ids sent (both lists pooled into one field), skill_level / category / cook_time = " +
          "100 or 0; match_pct = mean of those. criteria_match on each card shows the " +
          "breakdown. /search/match measures recipe coverage instead. Optional min_match=0-100 " +
          "floor. Omitted sort = match when anything was filled in, newest otherwise. " +
          "A non-empty q is saved to recent searches.",
      },
    },
  )

  // GET /search/match — pantry match with match percentages
  .get(
    "/search/match",
    ({ query, currentUser }) => searchService.match(query, currentUser),
    {
      query: MatchQueryDTO,
      response: { 200: MatchResponseDTO },
      detail: {
        tags: ["Search"],
        summary: "Match recipes against my ingredients/equipment",
        description:
          "Rank published recipes by how much of each recipe the given ingredient_ids/" +
          "equipment_ids cover (% = matched ÷ recipe total per dimension; match_pct = average " +
          "of the provided dimensions). Needs ≥ 1 matched item; sorted match_pct desc, " +
          "then newest. Optional min_match=0-100 floor. At least one list is required. " +
          "q / max_cook_time / skill_level_id / category_id (added 2026-07-29) narrow the " +
          "result set as HARD filters — every q token must match — and never move match_pct, " +
          "which stays pure recipe coverage. That is the mirror image of /search/recipes, " +
          "where the same criteria are soft and scored. A q here is not saved to recent " +
          "searches.",
      },
    },
  )

  // GET /search/recent
  .get("/search/recent", ({ currentUser }) => searchService.getRecent(currentUser), {
    response: { 200: RecentSearchResponseDTO },
    detail: {
      tags: ["Search"],
      summary: "Recent searches",
      description: "Latest first, capped at 10.",
    },
  })

  // DELETE /search/recent/{keyword}
  .delete(
    "/search/recent/:keyword",
    async ({ params, currentUser, set }) => {
      await searchService.deleteRecent(params.keyword, currentUser);
      set.status = 204;
    },
    {
      params: RecentKeywordParams,
      response: { 204: t.Void() },
      detail: {
        tags: ["Search"],
        summary: "Remove a recent keyword",
        description: "Idempotent — removing an unknown keyword still returns 204.",
      },
    },
  )

  // GET /ingredients?q= — autocomplete for form inputs + filters
  .get("/ingredients", ({ query }) => searchService.autocompleteIngredients(query), {
    query: AutocompleteQueryDTO,
    response: { 200: IngredientAutocompleteDTO },
    detail: {
      tags: ["Search"],
      summary: "Ingredient autocomplete",
      description:
        "Case-insensitive **substring** match on active ingredient names (`is_active = true`, " +
        "soft-deleted hidden) — names that *start* with `q` are listed first, then the rest, " +
        "each group A→Z. `%` and `_` in `q` are matched literally. `limit` default 10, max 20. " +
        "Blank/omitted `q` returns the first `limit` names. Bearer required. " +
        "Example: `?q=shr` → `[{ ingredient_id: 5, name: \"Shrimp\" }]`.",
    },
  })

  // GET /units?q=
  .get("/units", ({ query }) => searchService.autocompleteUnits(query), {
    query: AutocompleteQueryDTO,
    response: { 200: UnitAutocompleteDTO },
    detail: {
      tags: ["Search"],
      summary: "Unit autocomplete",
      description:
        "Case-insensitive **substring** match on active unit names (`is_active = true`, " +
        "soft-deleted hidden) — names that *start* with `q` are listed first, then the rest, " +
        "each group A→Z. `%` and `_` in `q` are matched literally. `limit` default 10, max 20. " +
        "Blank/omitted `q` returns the first `limit` names. Bearer required. " +
        "Example: `?q=tb` → `[{ unit_id: 2, name: \"tbsp\" }]`.",
    },
  })

  // GET /equipment?q= — autocomplete (extends spec; mirrors /ingredients + /units)
  .get("/equipment", ({ query }) => searchService.autocompleteEquipment(query), {
    query: AutocompleteQueryDTO,
    response: { 200: EquipmentAutocompleteDTO },
    detail: {
      tags: ["Search"],
      summary: "Equipment autocomplete",
      description:
        "Case-insensitive **substring** match on active equipment names (`is_active = true`, " +
        "soft-deleted hidden) — names that *start* with `q` are listed first, then the rest, " +
        "each group A→Z. `%` and `_` in `q` are matched literally. `limit` default 10, max 20. " +
        "Blank/omitted `q` returns the first `limit` names. Bearer required. " +
        "Example: `?q=an` → `[{ equipment_id: 3, name: \"Pan\" }]`.",
    },
  });
