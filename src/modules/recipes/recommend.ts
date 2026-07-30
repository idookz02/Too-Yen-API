/**
 * Affinity profile for `GET /recipes?sort=recommended` (ADR-013).
 *
 * Everything tunable about the recommendation lives here, and the profile is
 * built as a pure function so the weighting/cap/IDF rules are unit-testable —
 * only the final score composition happens in SQL (see
 * `recipesRepository.listRecommendedCards`).
 *
 * The profile is a per-user set of weighted master ids: "this user cooks with
 * these ingredients, these cooking methods, these categories". Signals are the
 * user's own finished recipes plus the recipes they favorited or liked; recent
 * searches are deliberately NOT a signal (ADR-013 — free text, and only
 * `/search/recipes?q=` ever writes them, so coverage is uneven).
 */

/** Interest sources, strongest first. A recipe reachable from several sources
 *  counts once, at its strongest weight (not the sum). */
export const SOURCE_WEIGHT = { own: 3, favorite: 2, like: 1 } as const;
export type AffinitySource = keyof typeof SOURCE_WEIGHT;

/** Newest-first cap per source — keeps a user with 500 likes from drowning out
 *  the 3 recipes they wrote. No recency decay: caps keep the profile fresh and
 *  the result deterministic for tests. */
export const SOURCE_CAP: Record<AffinitySource, number> = {
  own: 10,
  favorite: 20,
  like: 20,
};

/** Own-recipe statuses that count as a signal: a draft is unfinished, so it is
 *  excluded; a private recipe is a finished one the user chose not to publish. */
export const OWN_SIGNAL_STATUSES = ["published", "private"] as const;

/** Weights inside affinity. Ingredient leads because it carries the IDF term
 *  and is therefore the specific signal; category is coarse (one per recipe). */
export const DIMENSION_WEIGHT = {
  ingredient: 0.5,
  cookingMethod: 0.3,
  category: 0.2,
} as const;

/** Final score = affinity + freshness + engagement, all terms in 0..1. */
export const SCORE_WEIGHT = {
  affinity: 0.6,
  freshness: 0.3,
  engagement: 0.1,
} as const;

/** freshness = 1 / (1 + age_days / FRESHNESS_SCALE_DAYS). */
export const FRESHNESS_SCALE_DAYS = 14;

/** engagement = likes / (likes + ENGAGEMENT_K) — bounded and page-independent
 *  (a "divide by the max in this page" normalizer would shift between pages). */
export const ENGAGEMENT_K = 10;

export type AffinitySeedRow = {
  recipeId: number;
  source: AffinitySource;
  ingredientIds: number[];
  cookingMethodIds: number[];
  categoryId: number | null;
};

/** Published-recipe count per ingredient, for the IDF term. */
export type IngredientFrequency = {
  publishedCount: number;
  documentFrequency: Map<number, number>;
};

export type WeightedId = { id: number; weight: number };

export type AffinityProfile = {
  ingredients: WeightedId[];
  cookingMethods: WeightedId[];
  categories: WeightedId[];
  /** Per-dimension weight sums — the normalizers that make each `*_sim` land in
   *  0..1 independently of which page is being served. */
  ingredientTotal: number;
  cookingMethodTotal: number;
  categoryTotal: number;
};

export const EMPTY_AFFINITY_PROFILE: AffinityProfile = {
  ingredients: [],
  cookingMethods: [],
  categories: [],
  ingredientTotal: 0,
  cookingMethodTotal: 0,
  categoryTotal: 0,
};

/** An ingredient in few published recipes says more about taste than fish sauce
 *  (which is in nearly all of them). `df = 0` cannot happen for a profile
 *  ingredient in practice — it is guarded anyway so the term stays finite. */
export const inverseDocumentFrequency = (
  publishedCount: number,
  documentFrequency: number,
): number => Math.log(1 + publishedCount / Math.max(documentFrequency, 1));

const accumulate = (into: Map<number, number>, id: number, weight: number): void => {
  into.set(id, (into.get(id) ?? 0) + weight);
};

const toWeightedIds = (weights: Map<number, number>): WeightedId[] =>
  [...weights]
    .filter(([, weight]) => weight > 0)
    .map(([id, weight]) => ({ id, weight }))
    .sort((a, b) => b.weight - a.weight || a.id - b.id);

const sumWeights = (items: WeightedId[]): number =>
  items.reduce((total, item) => total + item.weight, 0);

/**
 * Fold the seed recipes into weighted master ids. Pure: same input, same
 * profile — the caller supplies both the seeds (already capped per source by
 * the repository) and the ingredient frequencies.
 */
export function buildAffinityProfile(
  seeds: AffinitySeedRow[],
  frequency: IngredientFrequency,
): AffinityProfile {
  // one row per recipe, strongest source wins
  const seedWeight = new Map<number, number>();
  const seedById = new Map<number, AffinitySeedRow>();
  for (const seed of seeds) {
    const weight = SOURCE_WEIGHT[seed.source];
    const known = seedWeight.get(seed.recipeId);
    if (known == null || weight > known) {
      seedWeight.set(seed.recipeId, weight);
      seedById.set(seed.recipeId, seed);
    }
  }

  const ingredients = new Map<number, number>();
  const cookingMethods = new Map<number, number>();
  const categories = new Map<number, number>();

  for (const [recipeId, weight] of seedWeight) {
    const seed = seedById.get(recipeId)!;
    for (const id of seed.ingredientIds) accumulate(ingredients, id, weight);
    for (const id of seed.cookingMethodIds) accumulate(cookingMethods, id, weight);
    if (seed.categoryId != null) accumulate(categories, seed.categoryId, weight);
  }

  // IDF applies to the ingredient dimension only (the other two are low-cardinality)
  for (const [id, weight] of ingredients) {
    const idf = inverseDocumentFrequency(
      frequency.publishedCount,
      frequency.documentFrequency.get(id) ?? 0,
    );
    ingredients.set(id, weight * idf);
  }

  const profile = {
    ingredients: toWeightedIds(ingredients),
    cookingMethods: toWeightedIds(cookingMethods),
    categories: toWeightedIds(categories),
  };
  return {
    ...profile,
    ingredientTotal: sumWeights(profile.ingredients),
    cookingMethodTotal: sumWeights(profile.cookingMethods),
    categoryTotal: sumWeights(profile.categories),
  };
}

/** The final weighted sum. The database orders by the same three components
 *  (composed in SQL so ORDER BY + LIMIT stay there); this recomposes the number
 *  for the rows that come back — one formula, kept in one place. */
export const composeScore = (c: {
  affinity: number;
  freshness: number;
  engagement: number;
}): number =>
  SCORE_WEIGHT.affinity * c.affinity +
  SCORE_WEIGHT.freshness * c.freshness +
  SCORE_WEIGHT.engagement * c.engagement;

/** A brand-new user has no signal at all. There is no special case for it: the
 *  score simply collapses to freshness + engagement, and every published recipe
 *  is still a candidate (affinity ranks, it never filters). */
export const isEmptyProfile = (p: AffinityProfile): boolean =>
  p.ingredients.length === 0 && p.cookingMethods.length === 0 && p.categories.length === 0;
