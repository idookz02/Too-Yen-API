import { bigint, boolean, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";

export const masterCookingMethod = pgTable("master_cooking_method", {
  cookingMethodId: bigint("cooking_method_id", { mode: "number" })
    .primaryKey()
    .generatedAlwaysAsIdentity(),
  name: varchar("name", { length: 100 }).notNull().unique("master_cooking_method_name_key"),
  isActive: boolean("is_active").notNull().default(true),
  iconPath: varchar("icon_path", { length: 500 }), // master-icons object path (ADR-009)
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }) // set_updated_at() trigger
    .notNull()
    .defaultNow(),
}).enableRLS();
