/**
 * Affinity profile rules for `GET /recipes?sort=recommended` (ADR-013).
 *
 * The profile is where every recommendation policy lives (source weights, caps,
 * dedupe, IDF), so it is the part worth unit-testing. The final score
 * composition happens in SQL and is checked by `bun run smoke` against the real
 * database instead.
 */
import { describe, expect, it } from "bun:test";
import {
  buildAffinityProfile,
  composeScore,
  inverseDocumentFrequency,
  isEmptyProfile,
  SCORE_WEIGHT,
  SOURCE_WEIGHT,
  type AffinitySeedRow,
  type IngredientFrequency,
} from "../src/modules/recipes/recommend";

const seed = (over: Partial<AffinitySeedRow> = {}): AffinitySeedRow => ({
  recipeId: 1,
  source: "like",
  ingredientIds: [],
  cookingMethodIds: [],
  categoryId: null,
  ...over,
});

/** No IDF effect: ln(1 + 1/1) applied uniformly, so weight ratios are unchanged. */
const flatFrequency = (ingredientIds: number[]): IngredientFrequency => ({
  publishedCount: 1,
  documentFrequency: new Map(ingredientIds.map((id) => [id, 1])),
});

const weightOf = (items: { id: number; weight: number }[], id: number) =>
  items.find((i) => i.id === id)?.weight ?? 0;

describe("buildAffinityProfile", () => {
  it("weights each dimension by the source of the seed recipe", () => {
    const seeds = [
      seed({ recipeId: 1, source: "own", cookingMethodIds: [10] }),
      seed({ recipeId: 2, source: "favorite", cookingMethodIds: [20] }),
      seed({ recipeId: 3, source: "like", cookingMethodIds: [30] }),
    ];
    const p = buildAffinityProfile(seeds, flatFrequency([]));
    expect(weightOf(p.cookingMethods, 10)).toBe(SOURCE_WEIGHT.own);
    expect(weightOf(p.cookingMethods, 20)).toBe(SOURCE_WEIGHT.favorite);
    expect(weightOf(p.cookingMethods, 30)).toBe(SOURCE_WEIGHT.like);
    expect(p.cookingMethodTotal).toBe(
      SOURCE_WEIGHT.own + SOURCE_WEIGHT.favorite + SOURCE_WEIGHT.like,
    );
  });

  it("counts a recipe once at its strongest source, never the sum", () => {
    const seeds = [
      seed({ recipeId: 7, source: "like", categoryId: 3 }),
      seed({ recipeId: 7, source: "own", categoryId: 3 }),
      seed({ recipeId: 7, source: "favorite", categoryId: 3 }),
    ];
    const p = buildAffinityProfile(seeds, flatFrequency([]));
    expect(weightOf(p.categories, 3)).toBe(SOURCE_WEIGHT.own);
  });

  it("adds up weights across seeds that share a master id", () => {
    const seeds = [
      seed({ recipeId: 1, source: "favorite", categoryId: 5 }),
      seed({ recipeId: 2, source: "like", categoryId: 5 }),
    ];
    const p = buildAffinityProfile(seeds, flatFrequency([]));
    expect(weightOf(p.categories, 5)).toBe(SOURCE_WEIGHT.favorite + SOURCE_WEIGHT.like);
  });

  it("skips a seed with no category instead of inventing one", () => {
    const p = buildAffinityProfile([seed({ categoryId: null })], flatFrequency([]));
    expect(p.categories).toEqual([]);
    expect(p.categoryTotal).toBe(0);
  });

  it("ranks a rare ingredient above a ubiquitous one at equal source weight", () => {
    const seeds = [seed({ source: "own", ingredientIds: [1, 2] })];
    const frequency: IngredientFrequency = {
      publishedCount: 100,
      documentFrequency: new Map([
        [1, 100], // in every published recipe — fish sauce
        [2, 2], // in two — the signal
      ]),
    };
    const p = buildAffinityProfile(seeds, frequency);
    expect(weightOf(p.ingredients, 2)).toBeGreaterThan(weightOf(p.ingredients, 1));
    expect(p.ingredients[0]!.id).toBe(2); // sorted strongest first
  });

  it("keeps an unseen ingredient finite (df = 0 guard)", () => {
    const p = buildAffinityProfile(
      [seed({ source: "own", ingredientIds: [42] })],
      { publishedCount: 10, documentFrequency: new Map() },
    );
    expect(Number.isFinite(weightOf(p.ingredients, 42))).toBe(true);
    expect(weightOf(p.ingredients, 42)).toBe(
      SOURCE_WEIGHT.own * inverseDocumentFrequency(10, 0),
    );
  });

  it("totals match the weights, so each dimension normalizes into 0..1", () => {
    const seeds = [
      seed({ recipeId: 1, source: "own", ingredientIds: [1], cookingMethodIds: [1], categoryId: 1 }),
      seed({ recipeId: 2, source: "like", ingredientIds: [2], cookingMethodIds: [2], categoryId: 2 }),
    ];
    const p = buildAffinityProfile(seeds, flatFrequency([1, 2]));
    const sum = (items: { weight: number }[]) => items.reduce((t, i) => t + i.weight, 0);
    expect(p.ingredientTotal).toBeCloseTo(sum(p.ingredients));
    expect(p.cookingMethodTotal).toBeCloseTo(sum(p.cookingMethods));
    expect(p.categoryTotal).toBeCloseTo(sum(p.categories));
  });

  it("an empty corpus zeroes the ingredient dimension without producing NaN", () => {
    const p = buildAffinityProfile(
      [seed({ source: "own", ingredientIds: [1] })],
      { publishedCount: 0, documentFrequency: new Map() },
    );
    expect(p.ingredients).toEqual([]);
    expect(p.ingredientTotal).toBe(0);
  });

  it("no seeds means an empty profile (new user)", () => {
    const p = buildAffinityProfile([], flatFrequency([]));
    expect(isEmptyProfile(p)).toBe(true);
  });
});

describe("composeScore", () => {
  it("weights the three components and stays inside 0..1", () => {
    expect(composeScore({ affinity: 1, freshness: 1, engagement: 1 })).toBeCloseTo(1);
    expect(composeScore({ affinity: 0, freshness: 0, engagement: 0 })).toBe(0);
    expect(composeScore({ affinity: 1, freshness: 0, engagement: 0 })).toBeCloseTo(
      SCORE_WEIGHT.affinity,
    );
  });

  it("a brand-new user's score is freshness + engagement only", () => {
    const fresh = composeScore({ affinity: 0, freshness: 1, engagement: 0 });
    const stale = composeScore({ affinity: 0, freshness: 0.1, engagement: 0 });
    expect(fresh).toBeGreaterThan(stale);
    expect(fresh).toBeCloseTo(SCORE_WEIGHT.freshness);
  });
});
