import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, type Executor } from "../../../db";
import { cartItem, ingredient, recipe, recipeIngredient, unit } from "../../../db/schema";

/** A recipe's ingredient line, as the recipe currently defines it. */
export type RecipeIngredientRow = {
  recipeId: number;
  recipeName: string | null;
  ingredientId: number;
  ingredientName: string;
  amount: number | null;
  unitId: number | null;
  unitName: string | null;
  sortOrder: number;
};

/** One cart row, with the recipe's quantity joined live (null when orphaned). */
export type CartRow = {
  recipeId: number;
  recipeName: string | null;
  ingredientId: number;
  ingredientName: string;
  amount: number | null;
  unitId: number | null;
  unitName: string | null;
  createdAt: Date;
};

/** postgres numeric arrives as a string; keep the null distinct from 0. */
const toNumber = (v: string | null) => (v === null ? null : Number(v));

export class CartRepository {
  /** recipe_id → status, for the published-only guard (ADR-015). */
  async findRecipeStatuses(recipeIds: number[], executor: Executor = db) {
    if (recipeIds.length === 0) return [];
    return executor
      .select({
        recipeId: recipe.recipeId,
        recipeName: recipe.recipeName,
        status: recipe.status,
      })
      .from(recipe)
      .where(inArray(recipe.recipeId, recipeIds));
  }

  /** Every ingredient line of the given recipes, ordered as the author wrote them. */
  async findRecipeIngredients(
    recipeIds: number[],
    executor: Executor = db,
  ): Promise<RecipeIngredientRow[]> {
    if (recipeIds.length === 0) return [];
    const rows = await executor
      .select({
        recipeId: recipeIngredient.recipeId,
        recipeName: recipe.recipeName,
        ingredientId: recipeIngredient.ingredientId,
        ingredientName: ingredient.name,
        amount: recipeIngredient.amount,
        unitId: recipeIngredient.unitId,
        unitName: unit.name,
        sortOrder: recipeIngredient.sortOrder,
      })
      .from(recipeIngredient)
      .innerJoin(recipe, eq(recipe.recipeId, recipeIngredient.recipeId))
      .innerJoin(ingredient, eq(ingredient.ingredientId, recipeIngredient.ingredientId))
      .leftJoin(unit, eq(unit.unitId, recipeIngredient.unitId))
      .where(inArray(recipeIngredient.recipeId, recipeIds))
      .orderBy(asc(recipeIngredient.recipeId), asc(recipeIngredient.sortOrder));
    return rows.map((r) => ({ ...r, amount: toNumber(r.amount) }));
  }

  /** Idempotent bulk add — re-adding an item is a no-op, not a conflict. */
  async addItems(
    userId: number,
    rows: { recipeId: number; ingredientId: number }[],
    executor: Executor = db,
  ): Promise<number> {
    if (rows.length === 0) return 0;
    const inserted = await executor
      .insert(cartItem)
      .values(rows.map((r) => ({ userId, recipeId: r.recipeId, ingredientId: r.ingredientId })))
      .onConflictDoNothing()
      .returning({ ingredientId: cartItem.ingredientId });
    return inserted.length;
  }

  /**
   * The whole cart (or one recipe's group). LEFT joins recipe_ingredient so a
   * row whose ingredient was later removed from the recipe still comes back,
   * just without amount/unit (ADR-015).
   */
  async listCart(
    userId: number,
    recipeId?: number,
    executor: Executor = db,
  ): Promise<CartRow[]> {
    const rows = await executor
      .select({
        recipeId: cartItem.recipeId,
        recipeName: recipe.recipeName,
        ingredientId: cartItem.ingredientId,
        ingredientName: ingredient.name,
        amount: recipeIngredient.amount,
        unitId: recipeIngredient.unitId,
        unitName: unit.name,
        createdAt: cartItem.createdAt,
        sortOrder: recipeIngredient.sortOrder,
      })
      .from(cartItem)
      .innerJoin(recipe, eq(recipe.recipeId, cartItem.recipeId))
      .innerJoin(ingredient, eq(ingredient.ingredientId, cartItem.ingredientId))
      .leftJoin(
        recipeIngredient,
        and(
          eq(recipeIngredient.recipeId, cartItem.recipeId),
          eq(recipeIngredient.ingredientId, cartItem.ingredientId),
        ),
      )
      .leftJoin(unit, eq(unit.unitId, recipeIngredient.unitId))
      .where(
        recipeId === undefined
          ? eq(cartItem.userId, userId)
          : and(eq(cartItem.userId, userId), eq(cartItem.recipeId, recipeId)),
      )
      .orderBy(
        asc(cartItem.recipeId),
        // orphans (null sort_order) sink to the bottom of their group
        sql`${recipeIngredient.sortOrder} asc nulls last`,
        asc(ingredient.name),
      );
    return rows.map(({ sortOrder: _sortOrder, ...r }) => ({ ...r, amount: toNumber(r.amount) }));
  }

  /** Which of these (recipe, ingredient) pairs are already in the cart. */
  async findExisting(
    userId: number,
    recipeIds: number[],
    executor: Executor = db,
  ): Promise<{ recipeId: number; ingredientId: number }[]> {
    if (recipeIds.length === 0) return [];
    return executor
      .select({ recipeId: cartItem.recipeId, ingredientId: cartItem.ingredientId })
      .from(cartItem)
      .where(and(eq(cartItem.userId, userId), inArray(cartItem.recipeId, recipeIds)));
  }

  async countItems(userId: number, executor: Executor = db): Promise<number> {
    const [row] = await executor
      .select({ total: sql<number>`count(*)`.mapWith(Number) })
      .from(cartItem)
      .where(eq(cartItem.userId, userId));
    return row?.total ?? 0;
  }

  async deleteItem(
    userId: number,
    recipeId: number,
    ingredientId: number,
    executor: Executor = db,
  ): Promise<void> {
    await executor
      .delete(cartItem)
      .where(
        and(
          eq(cartItem.userId, userId),
          eq(cartItem.recipeId, recipeId),
          eq(cartItem.ingredientId, ingredientId),
        ),
      );
  }

  async deleteRecipeGroup(
    userId: number,
    recipeId: number,
    executor: Executor = db,
  ): Promise<void> {
    await executor
      .delete(cartItem)
      .where(and(eq(cartItem.userId, userId), eq(cartItem.recipeId, recipeId)));
  }
}

export const cartRepository = new CartRepository();
