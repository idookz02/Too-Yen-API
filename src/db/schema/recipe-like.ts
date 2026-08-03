import { bigint, foreignKey, pgTable, primaryKey, timestamp } from "drizzle-orm/pg-core";
import { recipe } from "./recipe";
import { users } from "./users";

// ===== Engagement (ADR-006, ADR-008: counts via COUNT, no denormalization) =====

export const recipeLike = pgTable(
  "recipe_like",
  {
    recipeId: bigint("recipe_id", { mode: "number" }).notNull(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ name: "recipe_like_pkey", columns: [t.recipeId, t.userId] }),
    foreignKey({
      name: "recipe_like_recipe_id_fkey",
      columns: [t.recipeId],
      foreignColumns: [recipe.recipeId],
    }).onDelete("cascade"),
    foreignKey({
      name: "recipe_like_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.userId],
    }).onDelete("cascade"),
  ],
).enableRLS();
