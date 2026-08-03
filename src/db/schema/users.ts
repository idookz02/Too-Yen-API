import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, integer, pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { masterTier } from "./master-tier";

// ===== Users =====

export const users = pgTable(
  "users",
  {
    userId: bigint("user_id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    email: varchar("email", { length: 255 }).notNull().unique("users_email_key"),
    username: varchar("username", { length: 100 }).notNull().unique("users_username_key"),
    passwordHash: varchar("password_hash", { length: 255 }).notNull(),
    displayName: varchar("display_name", { length: 100 }).notNull(),
    profilePicturePath: varchar("profile_picture_path", { length: 500 }),
    role: text("role").notNull().default("user"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }) // set_updated_at() trigger
      .notNull()
      .defaultNow(),
    // added by 003_user_tier.sql; set by DB trigger on insert (ADR-012)
    tierId: bigint("tier_id", { mode: "number" }),
    // added by 010_tier_points.sql; written by recalc_user_tier() alongside tier_id
    tierPoints: integer("tier_points").notNull().default(0),
  },
  (t) => [
    // written the way Postgres stores it, not `in (...)`: drizzle-kit compares the
    // constraint expression as a string, so an equivalent-but-differently-spelled
    // predicate reads as a change and emits a needless DROP/ADD.
    check("users_role_check", sql.raw(`role = ANY (ARRAY['user'::text, 'admin'::text])`)),
    foreignKey({
      name: "users_tier_id_fkey",
      columns: [t.tierId],
      foreignColumns: [masterTier.tierId],
    }).onDelete("restrict"),
  ],
).enableRLS();
