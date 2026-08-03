import { bigint, boolean, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";

// ===== Master data (ADR-003 soft delete, ADR-004 separate tables) =====

export const masterSkillLevel = pgTable("master_skill_level", {
  skillLevelId: bigint("skill_level_id", { mode: "number" })
    .primaryKey()
    .generatedAlwaysAsIdentity(),
  name: varchar("name", { length: 100 }).notNull().unique("master_skill_level_name_key"),
  isActive: boolean("is_active").notNull().default(true),
  iconPath: varchar("icon_path", { length: 500 }), // master-icons object path (ADR-009)
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }) // set_updated_at() trigger
    .notNull()
    .defaultNow(),
}).enableRLS();
