import {
  cartRepository,
  type CartRepository,
  type CartRow,
  type RecipeIngredientRow,
} from "../repositories/cart.repository";
import { badRequest } from "../../../shared/utils/errors";
import type { CurrentUser } from "../../../shared/plugins/auth.plugin";
import type { AddCartItemsInput, MissingIngredientsInput } from "../dto/cart.dto";

export type CartServiceDeps = { repo?: CartRepository };

const key = (recipeId: number, ingredientId: number) => `${recipeId}:${ingredientId}`;

export class CartService {
  private readonly repo: CartRepository;

  constructor(deps: CartServiceDeps = {}) {
    this.repo = deps.repo ?? cartRepository;
  }

  // ===== 1. POST /cart/missing — stateless diff =====

  /**
   * What each recipe needs that the caller does not have. The pantry is passed
   * in per request (ADR-015: no pantry table), exactly like /search/match.
   * Recipe ids that are not published — or do not exist — are silently omitted
   * rather than 404'd: search results go stale, and answering for a draft would
   * leak another user's unpublished ingredient list.
   */
  async missing(input: MissingIngredientsInput, user: CurrentUser) {
    const recipeIds = unique(input.recipe_ids);
    const have = new Set(input.ingredient_ids ?? []);

    const published = await this.publishedIds(recipeIds);
    const lines = await this.repo.findRecipeIngredients([...published]);
    const inCart = new Set(
      (await this.repo.findExisting(user.userId, [...published])).map((r) =>
        key(r.recipeId, r.ingredientId),
      ),
    );

    const byRecipe = groupBy(lines, (l) => l.recipeId);
    // preserve the order the caller sent the recipes in (their search ranking)
    return {
      data: recipeIds
        .filter((id) => published.has(id))
        .map((recipeId) => {
          const rows = byRecipe.get(recipeId) ?? [];
          const missing = rows.filter((r) => !have.has(r.ingredientId));
          return {
            recipe_id: recipeId,
            recipe_name: rows[0]?.recipeName ?? null,
            total_count: rows.length,
            have_count: rows.length - missing.length,
            missing_count: missing.length,
            missing: missing.map((r) => ({
              ingredient_id: r.ingredientId,
              name: r.ingredientName,
              amount: r.amount,
              unit_id: r.unitId,
              unit_name: r.unitName,
              in_cart: inCart.has(key(recipeId, r.ingredientId)),
            })),
          };
        }),
    };
  }

  // ===== 2. POST /cart/items — add, grouped per recipe =====

  /**
   * Idempotent. Every posted ingredient must actually belong to its recipe —
   * otherwise a client could attach arbitrary ingredients to a recipe group,
   * which would land in the cart as an instant orphan.
   */
  async addItems(input: AddCartItemsInput, user: CurrentUser) {
    const recipeIds = unique(input.items.map((i) => i.recipe_id));
    if (recipeIds.length !== input.items.length) {
      throw badRequest("recipe_id must not repeat across items", "VALIDATION_ERROR");
    }

    const published = await this.publishedIds(recipeIds);
    const notPublished = recipeIds.filter((id) => !published.has(id));
    if (notPublished.length > 0) {
      throw badRequest(
        `Recipe not found or not published: ${notPublished.join(", ")}`,
        "VALIDATION_ERROR",
      );
    }

    const lines = await this.repo.findRecipeIngredients(recipeIds);
    const allowed = new Set(lines.map((l) => key(l.recipeId, l.ingredientId)));

    const rows: { recipeId: number; ingredientId: number }[] = [];
    const invalid: string[] = [];
    for (const item of input.items) {
      for (const ingredientId of unique(item.ingredient_ids)) {
        if (!allowed.has(key(item.recipe_id, ingredientId))) {
          invalid.push(`recipe ${item.recipe_id} / ingredient ${ingredientId}`);
        } else {
          rows.push({ recipeId: item.recipe_id, ingredientId });
        }
      }
    }
    if (invalid.length > 0) {
      throw badRequest(
        `Ingredient is not part of the recipe: ${invalid.join("; ")}`,
        "VALIDATION_ERROR",
      );
    }

    const added = await this.repo.addItems(user.userId, rows);
    return {
      added,
      skipped: rows.length - added, // already in the cart
      total_items: await this.repo.countItems(user.userId),
    };
  }

  // ===== 3. GET /cart — grouped by recipe =====

  async getCart(query: { recipe_id?: number }, user: CurrentUser) {
    const rows = await this.repo.listCart(user.userId, query.recipe_id);
    const groups = groupBy(rows, (r) => r.recipeId);
    return {
      data: [...groups.entries()].map(([recipeId, items]) => ({
        recipe_id: recipeId,
        recipe_name: items[0]?.recipeName ?? null,
        item_count: items.length,
        items: items.map((r) => ({
          ingredient_id: r.ingredientId,
          name: r.ingredientName,
          amount: r.amount,
          unit_id: r.unitId,
          unit_name: r.unitName,
          created_at: r.createdAt.toISOString(),
        })),
      })),
      total_items: rows.length,
    };
  }

  // ===== 4. GET /cart/summary — across every recipe =====

  /**
   * Amounts are summed only within an identical unit: "200 g shrimp" and
   * "2 ตัว shrimp" are not addable, and neither is a line with no amount at
   * all (both columns are nullable). Each ingredient therefore carries a list
   * of quantities, not one scalar (ADR-015).
   */
  async getSummary(user: CurrentUser) {
    const rows = await this.repo.listCart(user.userId);
    const byIngredient = groupBy(rows, (r) => r.ingredientId);

    const data = [...byIngredient.entries()]
      .map(([ingredientId, items]) => {
        const buckets = new Map<
          string,
          { amount: number | null; unit_id: number | null; unit_name: string | null }
        >();
        for (const r of items) {
          // a missing amount cannot join a sum — it gets its own "unquantified" bucket
          const bucketKey = r.amount === null ? "none" : `unit:${r.unitId ?? "null"}`;
          const existing = buckets.get(bucketKey);
          if (!existing) {
            buckets.set(bucketKey, {
              amount: r.amount,
              unit_id: r.amount === null ? null : r.unitId,
              unit_name: r.amount === null ? null : r.unitName,
            });
          } else if (existing.amount !== null && r.amount !== null) {
            existing.amount = round2(existing.amount + r.amount);
          }
        }
        return {
          ingredient_id: ingredientId,
          name: items[0]!.ingredientName,
          recipe_count: new Set(items.map((r) => r.recipeId)).size,
          quantities: [...buckets.values()],
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    return { data, total_ingredients: data.length };
  }

  // ===== 5. DELETE =====

  async removeItem(recipeId: number, ingredientId: number, user: CurrentUser) {
    await this.repo.deleteItem(user.userId, recipeId, ingredientId);
  }

  async removeRecipeGroup(recipeId: number, user: CurrentUser) {
    await this.repo.deleteRecipeGroup(user.userId, recipeId);
  }

  // ===== helpers =====

  private async publishedIds(recipeIds: number[]): Promise<Set<number>> {
    const rows = await this.repo.findRecipeStatuses(recipeIds);
    return new Set(rows.filter((r) => r.status === "published").map((r) => r.recipeId));
  }
}

const unique = <T>(xs: T[]) => [...new Set(xs)];

const round2 = (n: number) => Math.round(n * 100) / 100;

function groupBy<T, K>(rows: T[], by: (row: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const row of rows) {
    const k = by(row);
    const bucket = map.get(k);
    if (bucket) bucket.push(row);
    else map.set(k, [row]);
  }
  return map;
}

export const cartService = new CartService();

export type { CartRow, RecipeIngredientRow };
