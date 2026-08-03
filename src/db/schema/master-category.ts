import { bigint, boolean, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";

export const masterCategory = pgTable("master_category", {
  categoryId: bigint("category_id", { mode: "number" })
    .primaryKey()
    .generatedAlwaysAsIdentity(),
  name: varchar("name", { length: 100 }).notNull().unique("master_category_name_key"),
  isActive: boolean("is_active").notNull().default(true),
  iconPath: varchar("icon_path", { length: 500 }), // master-icons object path (ADR-009)
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }) // set_updated_at() trigger
    .notNull()
    .defaultNow(),
}).enableRLS();
