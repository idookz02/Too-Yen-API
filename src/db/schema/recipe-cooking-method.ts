import { bigint, foreignKey, index, pgTable, primaryKey } from "drizzle-orm/pg-core";
import { recipe } from "./recipe";
import { masterCookingMethod } from "./master-cooking-method";

// ===== Cooking-method junction (multi cooking methods per recipe) =====
// A recipe can carry more than one cooking method (mirrors recipe_equipment).

export const recipeCookingMethod = pgTable(
  "recipe_cooking_method",
  {
    recipeId: bigint("recipe_id", { mode: "number" }).notNull(),
    cookingMethodId: bigint("cooking_method_id", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ name: "recipe_cooking_method_pkey", columns: [t.recipeId, t.cookingMethodId] }),
    foreignKey({
      name: "recipe_cooking_method_recipe_id_fkey",
      columns: [t.recipeId],
      foreignColumns: [recipe.recipeId],
    }).onDelete("cascade"),
    foreignKey({
      name: "recipe_cooking_method_cooking_method_id_fkey",
      columns: [t.cookingMethodId],
      foreignColumns: [masterCookingMethod.cookingMethodId],
    }).onDelete("restrict"),
    index("idx_recipe_cooking_method_reverse").on(t.cookingMethodId),
  ],
).enableRLS();
