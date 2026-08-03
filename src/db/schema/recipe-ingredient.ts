import {
  bigint,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
} from "drizzle-orm/pg-core";
import { recipe } from "./recipe";
import { ingredient } from "./ingredient";
import { unit } from "./unit";

export const recipeIngredient = pgTable(
  "recipe_ingredient",
  {
    recipeId: bigint("recipe_id", { mode: "number" }).notNull(),
    ingredientId: bigint("ingredient_id", { mode: "number" }).notNull(),
    amount: numeric("amount", { precision: 10, scale: 2 }),
    unitId: bigint("unit_id", { mode: "number" }),
    sortOrder: integer("sort_order").notNull(),
  },
  (t) => [
    primaryKey({ name: "recipe_ingredient_pkey", columns: [t.recipeId, t.ingredientId] }),
    foreignKey({
      name: "recipe_ingredient_recipe_id_fkey",
      columns: [t.recipeId],
      foreignColumns: [recipe.recipeId],
    }).onDelete("cascade"),
    foreignKey({
      name: "recipe_ingredient_ingredient_id_fkey",
      columns: [t.ingredientId],
      foreignColumns: [ingredient.ingredientId],
    }).onDelete("restrict"),
    foreignKey({
      name: "recipe_ingredient_unit_id_fkey",
      columns: [t.unitId],
      foreignColumns: [unit.unitId],
    }).onDelete("restrict"),
    index("idx_recipe_ingredient_reverse").on(t.ingredientId), // advanced search filter
  ],
).enableRLS();
