import { sql } from "drizzle-orm";
import { bigint, foreignKey, index, integer, pgTable, primaryKey, timestamp } from "drizzle-orm/pg-core";
import { recipe } from "./recipe";
import { users } from "./users";

// ===== Cook mode: step-by-step progress + completion (ADR-014) =====
// One row per (recipe, user): the PK is what makes the 30-point award
// once-per-pair, so re-cooking the same recipe cannot farm points.

export const recipeCookProgress = pgTable(
  "recipe_cook_progress",
  {
    userId: bigint("user_id", { mode: "number" }).notNull(),
    recipeId: bigint("recipe_id", { mode: "number" }).notNull(),
    /** Steps viewed in ORDINAL order (by step_number asc), not raw step_number:
     *  cooking_step guarantees uniqueness, not a contiguous 1..N. */
    stepsViewed: integer("steps_viewed").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Set when the cook confirms — 30 points to the author, 30 to the cook
     *  (recalc_user_tier counts these rows; see 011_cook_progress.sql). */
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "recipe_cook_progress_pkey", columns: [t.recipeId, t.userId] }),
    foreignKey({
      name: "recipe_cook_progress_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "recipe_cook_progress_recipe_id_fkey",
      columns: [t.recipeId],
      foreignColumns: [recipe.recipeId],
    }).onDelete("cascade"),
    index("idx_cook_progress_completed")
      .on(t.recipeId)
      .where(sql`(completed_at IS NOT NULL)`),
    index("idx_cook_progress_user_completed")
      .on(t.userId)
      .where(sql`(completed_at IS NOT NULL)`),
  ],
).enableRLS();
