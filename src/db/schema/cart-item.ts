import { bigint, foreignKey, index, pgTable, primaryKey, timestamp } from "drizzle-orm/pg-core";
import { ingredient } from "./ingredient";
import { recipe } from "./recipe";
import { users } from "./users";

// ===== Shopping cart: missing ingredients per recipe (ADR-015) =====
// One row per (user, recipe, ingredient): the composite PK makes "add to cart"
// idempotent and gives the per-recipe grouping the cart screen needs for free.
// Deliberately holds no amount/unit — those are joined live from
// recipe_ingredient at read time, so editing a recipe updates the cart too.

export const cartItem = pgTable(
  "cart_item",
  {
    userId: bigint("user_id", { mode: "number" }).notNull(),
    recipeId: bigint("recipe_id", { mode: "number" }).notNull(),
    ingredientId: bigint("ingredient_id", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // user_id leads, so the PK btree already serves "my whole cart" and
    // "my cart for recipe X" — no extra index for the read paths.
    primaryKey({ name: "cart_item_pkey", columns: [t.userId, t.recipeId, t.ingredientId] }),
    foreignKey({
      name: "cart_item_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "cart_item_recipe_id_fkey",
      columns: [t.recipeId],
      foreignColumns: [recipe.recipeId],
    }).onDelete("cascade"),
    foreignKey({
      name: "cart_item_ingredient_id_fkey",
      columns: [t.ingredientId],
      foreignColumns: [ingredient.ingredientId],
    }).onDelete("restrict"),
    index("idx_cart_item_recipe").on(t.recipeId), // recipe delete cascade
    index("idx_cart_item_ingredient").on(t.ingredientId), // FK restrict check on ingredient delete
  ],
).enableRLS();
