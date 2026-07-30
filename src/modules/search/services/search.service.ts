import {
  searchRepository,
  type MatchCardRow,
  type SearchCardRow,
  type SearchFilters,
  type SearchRepository,
} from "../repositories/search.repository";
import { mapRecipeCard } from "../../recipes/services/recipe-card";
import {
  storageService,
  type StorageService,
} from "../../../shared/services/storage.service";
import {
  mediaProcessingService,
  type MediaProcessingService,
} from "../../../shared/services/media-processing.service";
import {
  visionService,
  type VisionService,
} from "../../../shared/services/vision.service";
import { AppError, badRequest } from "../../../shared/utils/errors";
import { buildMasterIndex, matchDetected } from "./master-matcher";
import { paginated, parsePagination } from "../../../shared/utils/pagination";
import type { CurrentUser } from "../../../shared/plugins/auth.plugin";
import type { MatchQueryInput, SearchQueryInput } from "../dto/search.dto";

export const RECENT_SEARCH_LIMIT = 10; // decision 2026-07-10
const AUTOCOMPLETE_DEFAULT = 10;
const AUTOCOMPLETE_MAX = 20;

const parseCsvIds = (csv?: string): number[] =>
  csv ? [...new Set(csv.split(",").map(Number))] : [];

export type SearchServiceDeps = {
  repo?: SearchRepository;
  storage?: Pick<StorageService, "publicUrl">;
  vision?: Pick<VisionService, "analyzeFood">;
  media?: Pick<MediaProcessingService, "processImage">;
};

export class SearchService {
  private readonly repo: SearchRepository;
  private readonly storage: NonNullable<SearchServiceDeps["storage"]>;
  private readonly vision: NonNullable<SearchServiceDeps["vision"]>;
  private readonly media: NonNullable<SearchServiceDeps["media"]>;

  constructor(deps: SearchServiceDeps = {}) {
    this.repo = deps.repo ?? searchRepository;
    this.storage = deps.storage ?? storageService;
    this.vision = deps.vision ?? visionService;
    this.media = deps.media ?? mediaProcessingService;
  }

  /**
   * GET /search/recipes — every criterion is soft (amended 2026-07-29): one
   * filled-in field is enough to search with, and filling in more never
   * removes results, it only moves the percentage. Each field the caller
   * filled in weighs the same in match_pct.
   */
  async search(query: SearchQueryInput, user: CurrentUser) {
    const { page, limit, offset } = parsePagination(query);
    const q = query.q?.trim();
    const ingredientIds = parseCsvIds(query.ingredient_ids);
    const equipmentIds = parseCsvIds(query.equipment_ids);
    const filters: SearchFilters = {
      q: q || undefined,
      ingredientIds,
      equipmentIds,
      maxCookTime: query.max_cook_time,
      skillLevelId: query.skill_level_id,
      categoryId: query.category_id,
      minMatch: query.min_match,
    };

    // a real keyword is saved to recent searches automatically (AC M5)
    if (q) await this.repo.upsertRecent(user.userId, q);

    // omitted sort: best match first as soon as anything was filled in
    const asked = this.criteriaAsked(filters);
    const sort = query.sort ?? (asked.fields > 0 ? "match" : "newest");
    const [rows, total] = await Promise.all([
      this.repo.searchCards(filters, { sort, limit, offset }, user.userId),
      this.repo.countSearch(filters),
    ]);
    return paginated(
      rows.map((r) => this.mapSearchCard(r, user, asked)),
      page,
      limit,
      total,
    );
  }

  /** How much of each field the caller filled in — the denominators for the %. */
  private criteriaAsked(filters: SearchFilters) {
    const tokens = filters.q ? filters.q.split(/\s+/).filter(Boolean).length : 0;
    const ing = filters.ingredientIds.length;
    const eq = filters.equipmentIds.length;
    const fields =
      (tokens > 0 ? 1 : 0) +
      (ing + eq > 0 ? 1 : 0) +
      (filters.maxCookTime != null ? 1 : 0) +
      (filters.skillLevelId != null ? 1 : 0) +
      (filters.categoryId != null ? 1 : 0);
    return {
      tokens,
      ing,
      eq,
      cookTime: filters.maxCookTime != null,
      skill: filters.skillLevelId != null,
      category: filters.categoryId != null,
      fields,
    };
  }

  /**
   * Coverage of what the caller asked for. Per field: matched ÷ asked (or
   * 100/0 for the single-value ones); overall: the mean of the fields that
   * were filled in, so 10 ingredients still count as one field, same as q.
   */
  private mapSearchCard(
    row: SearchCardRow,
    user: CurrentUser,
    asked: ReturnType<SearchService["criteriaAsked"]>,
  ) {
    const pct = (matched: number, total: number) => (100 * matched) / total;
    const stat = (matched: number, total: number) => ({
      matched,
      total,
      pct: Math.round(pct(matched, total)),
    });
    const items = asked.ing + asked.eq;
    // raw (unrounded) so the mean matches the SQL expression min_match and the
    // "match" sort use — rounding happens once, on the way out
    const raw = {
      q: asked.tokens > 0 ? pct(row.qMatched, asked.tokens) : null,
      items: items > 0 ? pct(row.ingMatched + row.eqMatched, items) : null,
      skill_level: asked.skill ? 100 * row.skillMatched : null,
      category: asked.category ? 100 * row.categoryMatched : null,
      cook_time: asked.cookTime ? 100 * row.cookTimeMatched : null,
    };
    const filled = Object.values(raw).filter((p): p is number => p !== null);
    const round = (p: number | null) => (p === null ? null : Math.round(p));
    return {
      ...mapRecipeCard(row, user.userId, (b, p) => this.storage.publicUrl(b, p)),
      criteria_match: {
        q: round(raw.q),
        items: round(raw.items),
        skill_level: round(raw.skill_level),
        category: round(raw.category),
        cook_time: round(raw.cook_time),
      },
      ingredient_match: asked.ing > 0 ? stat(row.ingMatched, asked.ing) : null,
      equipment_match: asked.eq > 0 ? stat(row.eqMatched, asked.eq) : null,
      match_pct: filled.length
        ? Math.round(filled.reduce((a, b) => a + b, 0) / filled.length)
        : null,
    };
  }

  /**
   * GET /search/match — pantry match (decision 2026-07-10): given what I have,
   * rank published recipes by how much of each recipe I can cover.
   * % per dimension = matched ÷ recipe total; match_pct = average of the
   * provided dimensions; recipes need ≥ 1 matched item, sorted best-first.
   *
   * q / max_cook_time / skill_level_id / category_id (2026-07-29) narrow that
   * set as HARD filters and never enter match_pct — a pantry list is still
   * required, and a keyword here is not saved to recent searches (that stays a
   * /search/recipes behaviour).
   */
  async match(query: MatchQueryInput, user: CurrentUser) {
    const ingredientIds = parseCsvIds(query.ingredient_ids);
    const equipmentIds = parseCsvIds(query.equipment_ids);
    if (ingredientIds.length === 0 && equipmentIds.length === 0) {
      throw badRequest(
        "Provide ingredient_ids and/or equipment_ids",
        "VALIDATION_ERROR",
      );
    }

    const { page, limit, offset } = parsePagination(query);
    const input = {
      ingredientIds,
      equipmentIds,
      minMatch: query.min_match,
      q: query.q?.trim() || undefined,
      maxCookTime: query.max_cook_time,
      skillLevelId: query.skill_level_id,
      categoryId: query.category_id,
    };
    const [rows, total] = await Promise.all([
      this.repo.matchCards(input, { limit, offset }, user.userId),
      this.repo.countMatch(input),
    ]);

    const useIng = ingredientIds.length > 0;
    const useEq = equipmentIds.length > 0;
    return paginated(
      rows.map((r) => this.mapMatchCard(r, user, useIng, useEq)),
      page,
      limit,
      total,
    );
  }

  private mapMatchCard(
    row: MatchCardRow,
    user: CurrentUser,
    useIng: boolean,
    useEq: boolean,
  ) {
    const stat = (matched: number, total: number) => ({
      matched,
      total,
      pct: total > 0 ? Math.round((100 * matched) / total) : 0,
    });
    const ingredient_match = useIng ? stat(row.ingMatched, row.ingTotal) : null;
    const equipment_match = useEq ? stat(row.eqMatched, row.eqTotal) : null;
    const pcts = [ingredient_match?.pct, equipment_match?.pct].filter(
      (p): p is number => p !== undefined,
    );
    return {
      ...mapRecipeCard(row, user.userId, (b, p) => this.storage.publicUrl(b, p)),
      ingredient_match,
      equipment_match,
      match_pct: Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length),
    };
  }

  /**
   * POST /search/by-image (decision 2026-07-10; 1–5 photos since 2026-07-29) —
   * one-shot: analyze the photos with GPT-4o-mini, then search the existing
   * system with what was found.
   *
   * One photo behaves exactly as before: dish-name keyword hits (relevance
   * ranked) first, then pantry matches. Two or more are one basket of separate
   * items — there is no single dish to name, so the keyword half is skipped
   * and every card comes from the pantry match.
   */
  async searchByImage(images: File[], user: CurrentUser) {
    // downscale before sending to the vision API — fewer tokens, same answer.
    // All images are processed before the call so a bad one fails the request
    // without spending money on the others.
    // allSettled, not all: with two bad photos Promise.all surfaces whichever
    // lost the race, and the message names a position — so report the first
    // failure by index instead
    const settled = await Promise.allSettled(
      images.map((image) => this.media.processImage(image, "stepImage")),
    );
    const failedAt = settled.findIndex((r) => r.status === "rejected");
    if (failedAt !== -1) {
      const reason = (settled[failedAt] as PromiseRejectedResult).reason;
      const detail = reason instanceof AppError ? reason.message : "unsupported or corrupt image";
      throw badRequest(
        `Image ${failedAt + 1} of ${images.length} could not be processed: ${detail}`,
        reason instanceof AppError ? reason.code : "INVALID_IMAGE",
      );
    }
    const compressed = settled.map((r) => (r as PromiseFulfilledResult<File>).value);
    const analysis = await this.vision.analyzeFood(compressed);

    // map detected names (either language) onto master rows — whole tables
    // pulled once, then matched in memory (2026-07-29). One detected name can
    // now resolve to several rows: "egg" reaches both Egg and Eggs.
    const [ingredientRows, equipmentRows] = await Promise.all([
      this.repo.listActiveIngredients(),
      this.repo.listActiveEquipment(),
    ]);
    const matched = matchDetected(buildMasterIndex(ingredientRows), analysis.ingredients);
    const matchedEquipment = matchDetected(
      buildMasterIndex(equipmentRows),
      analysis.equipment,
    );

    const LIMIT = 20;
    const publicUrl: Parameters<typeof mapRecipeCard>[2] = (b, p) =>
      this.storage.publicUrl(b, p);

    // 1) dish-name keyword search (relevance-ranked)
    const dishQuery = analysis.dish?.th || analysis.dish?.en || undefined;
    // strictKeyword keeps the pre-2026-07-29 hard AND on q: a photo search must
    // find *this dish*, not every recipe sharing one word with its name — which
    // is also what lets the cards below claim match_pct: 100 honestly
    const keywordRows = dishQuery
      ? await this.repo.searchCards(
          { q: dishQuery, ingredientIds: [], equipmentIds: [], strictKeyword: true },
          { sort: "relevance", limit: LIMIT, offset: 0 },
          user.userId,
        )
      : [];

    // 2) pantry match on the detected ingredients + equipment
    const ingredientIds = matched.map((m) => m.id);
    const equipmentIds = matchedEquipment.map((m) => m.id);
    const matchRows =
      ingredientIds.length || equipmentIds.length
        ? await this.repo.matchCards(
            { ingredientIds, equipmentIds },
            { limit: LIMIT, offset: 0 },
            user.userId,
          )
        : [];

    // merge: keyword hits first, then ingredient matches not already present.
    // Cards mirror the /search/match shape exactly (decision 2026-07-10) so
    // the UI reuses one component: nullable ingredient_match/equipment_match
    // on every card + an overall match_pct (dish-name hit = 100).
    type MatchStat = { matched: number; total: number; pct: number };
    type ByImageCard = ReturnType<typeof mapRecipeCard> & {
      ingredient_match: MatchStat | null;
      equipment_match: MatchStat | null;
      match_pct: number;
      matched_by: "dish" | "ingredients";
    };
    const seen = new Set<number>();
    const data: ByImageCard[] = [];
    for (const row of keywordRows) {
      seen.add(row.recipeId);
      data.push({
        ...mapRecipeCard(row, user.userId, publicUrl),
        ingredient_match: null,
        equipment_match: null, // image search never filters by equipment
        match_pct: 100, // the recognized dish name matched this recipe directly
        matched_by: "dish",
      });
    }
    for (const row of matchRows) {
      if (seen.has(row.recipeId) || data.length >= LIMIT) continue;
      seen.add(row.recipeId);
      // same semantics as /search/match: per-dimension stat when that list was
      // provided, overall = average of the provided dimensions
      const stat = (m: number, t: number) => ({
        matched: m,
        total: t,
        pct: t > 0 ? Math.round((100 * m) / t) : 0,
      });
      const ingredient_match = ingredientIds.length
        ? stat(row.ingMatched, row.ingTotal)
        : null;
      const equipment_match = equipmentIds.length ? stat(row.eqMatched, row.eqTotal) : null;
      const pcts = [ingredient_match?.pct, equipment_match?.pct].filter(
        (p): p is number => p !== undefined,
      );
      data.push({
        ...mapRecipeCard(row, user.userId, publicUrl),
        ingredient_match,
        equipment_match,
        match_pct: Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length),
        matched_by: "ingredients",
      });
    }

    return {
      analysis: {
        dish_name: analysis.dish,
        ingredients_detected: analysis.ingredients,
        ingredients_matched: matched.map((m) => ({
          ingredient_id: m.id,
          name: m.name,
        })),
        equipment_detected: analysis.equipment,
        equipment_matched: matchedEquipment.map((m) => ({
          equipment_id: m.id,
          name: m.name,
        })),
      },
      data,
    };
  }

  // GET /search/recent — latest first, capped at 10 (decision 2026-07-10)
  async getRecent(user: CurrentUser) {
    const rows = await this.repo.listRecent(user.userId, RECENT_SEARCH_LIMIT);
    return {
      keywords: rows.map((r) => ({
        keyword: r.keyword,
        searched_at: r.searchedAt.toISOString(),
      })),
    };
  }

  // DELETE /search/recent/{keyword} — idempotent 204
  async deleteRecent(keyword: string, user: CurrentUser) {
    await this.repo.deleteRecent(user.userId, keyword);
  }

  // GET /ingredients?q=
  async autocompleteIngredients(query: { q?: string; limit?: number }) {
    const rows = await this.repo.autocompleteIngredients(
      query.q?.trim() ?? "",
      this.clampLimit(query.limit),
    );
    return { data: rows.map((r) => ({ ingredient_id: r.ingredientId, name: r.name })) };
  }

  // GET /units?q=
  async autocompleteUnits(query: { q?: string; limit?: number }) {
    const rows = await this.repo.autocompleteUnits(
      query.q?.trim() ?? "",
      this.clampLimit(query.limit),
    );
    return { data: rows.map((r) => ({ unit_id: r.unitId, name: r.name })) };
  }

  // GET /equipment?q=
  async autocompleteEquipment(query: { q?: string; limit?: number }) {
    const rows = await this.repo.autocompleteEquipment(
      query.q?.trim() ?? "",
      this.clampLimit(query.limit),
    );
    return { data: rows.map((r) => ({ equipment_id: r.equipmentId, name: r.name })) };
  }

  private clampLimit(limit?: number): number {
    return Math.min(AUTOCOMPLETE_MAX, Math.max(1, limit ?? AUTOCOMPLETE_DEFAULT));
  }
}

export const searchService = new SearchService();
