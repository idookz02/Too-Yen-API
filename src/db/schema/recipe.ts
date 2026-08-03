import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  varchar,
} from "drizzle-orm/pg-core";
import { users } from "./users";
import { masterSkillLevel } from "./master-skill-level";
import { masterCategory } from "./master-category";

// ===== Recipe (ADR-005 single table + status) =====

export const recipe = pgTable(
  "recipe",
  {
    recipeId: bigint("recipe_id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    recipeName: varchar("recipe_name", { length: 255 }),
    description: text("description"), // nullable while draft, required at publish (app-enforced)
    skillLevelId: bigint("skill_level_id", { mode: "number" }),
    cookTimeMinutes: integer("cook_time_minutes"), // ADR-011: user-entered minutes
    servings: integer("servings"), // how many servings the recipe yields (nullable, like cook_time)
    // cooking methods moved to the recipe_cooking_method junction (multi-value)
    categoryId: bigint("category_id", { mode: "number" }),
    status: text("status").notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // spelled as Postgres stores it — see the note in users.ts
    check(
      "recipe_status_check",
      sql.raw(`status = ANY (ARRAY['draft'::text, 'published'::text, 'private'::text])`),
    ),
    foreignKey({
      name: "recipe_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.userId],
    }).onDelete("restrict"),
    foreignKey({
      name: "recipe_skill_level_id_fkey",
      columns: [t.skillLevelId],
      foreignColumns: [masterSkillLevel.skillLevelId],
    }).onDelete("restrict"),
    foreignKey({
      name: "recipe_category_id_fkey",
      columns: [t.categoryId],
      foreignColumns: [masterCategory.categoryId],
    }).onDelete("restrict"),
    // .nullsFirst(): bare .desc() emits DESC NULLS LAST, prod is plain DESC
    index("idx_recipe_feed").on(t.status, t.publishedAt.desc().nullsFirst()),
    index("idx_recipe_owner").on(t.userId),
  ],
).enableRLS();
