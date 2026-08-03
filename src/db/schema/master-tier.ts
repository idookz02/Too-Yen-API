import {
  bigint,
  boolean,
  integer,
  pgTable,
  timestamp,
  varchar,
} from "drizzle-orm/pg-core";

// ADR-012 (+ amendment): user tier from points earned across own recipes
export const masterTier = pgTable("master_tier", {
  tierId: bigint("tier_id", { mode: "number" })
    .primaryKey()
    .generatedAlwaysAsIdentity(),
  name: varchar("name", { length: 100 }).notNull().unique("master_tier_name_key"),
  // 50/published recipe + 10/like + 10/favorite, self-engagement excluded
  minPoints: integer("min_points").notNull().unique("master_tier_min_points_key"),
  isActive: boolean("is_active").notNull().default(true),
  iconPath: varchar("icon_path", { length: 500 }), // master-icons object path (ADR-009)
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }) // set_updated_at() trigger
    .notNull()
    .defaultNow(),
}).enableRLS();
