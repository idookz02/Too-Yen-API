import {
  bigint,
  boolean,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  varchar,
} from "drizzle-orm/pg-core";
import { recipe } from "./recipe";
import { users } from "./users";

// ===== Comment (ADR-006, ADR-008) =====

export const comment = pgTable(
  "comment",
  {
    commentId: bigint("comment_id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    recipeId: bigint("recipe_id", { mode: "number" }).notNull(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    commentText: text("comment_text").notNull(),
    imagePath: varchar("image_path", { length: 500 }), // 1 attached image (ADR-009)
    isDeleted: boolean("is_deleted").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }), // nullable — set on edit
  },
  (t) => [
    foreignKey({
      name: "comment_recipe_id_fkey",
      columns: [t.recipeId],
      foreignColumns: [recipe.recipeId],
    }).onDelete("cascade"),
    foreignKey({
      name: "comment_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.userId],
    }).onDelete("restrict"),
    // .nullsFirst(): bare .desc() emits DESC NULLS LAST, prod is plain DESC
    index("idx_comment_recipe").on(t.recipeId, t.createdAt.desc().nullsFirst()),
  ],
).enableRLS();
