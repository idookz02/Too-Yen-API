import { bigint, foreignKey, index, pgTable, primaryKey, timestamp } from "drizzle-orm/pg-core";
import { recipe } from "./recipe";
import { users } from "./users";

export const recipeFavorite = pgTable(
  "recipe_favorite",
  {
    recipeId: bigint("recipe_id", { mode: "number" }).notNull(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ name: "recipe_favorite_pkey", columns: [t.recipeId, t.userId] }),
    foreignKey({
      name: "recipe_favorite_recipe_id_fkey",
      columns: [t.recipeId],
      foreignColumns: [recipe.recipeId],
    }).onDelete("cascade"),
    foreignKey({
      name: "recipe_favorite_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.userId],
    }).onDelete("cascade"),
    // .nullsFirst() matters: bare .desc() emits DESC NULLS LAST, prod is plain DESC
    index("idx_favorite_user").on(t.userId, t.createdAt.desc().nullsFirst()), // saved list
  ],
).enableRLS();
