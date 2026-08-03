import { bigint, foreignKey, index, pgTable, primaryKey } from "drizzle-orm/pg-core";
import { recipe } from "./recipe";
import { masterEquipment } from "./master-equipment";

// ===== Equipment junction (ADR-002) =====

export const recipeEquipment = pgTable(
  "recipe_equipment",
  {
    recipeId: bigint("recipe_id", { mode: "number" }).notNull(),
    equipmentId: bigint("equipment_id", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ name: "recipe_equipment_pkey", columns: [t.recipeId, t.equipmentId] }),
    foreignKey({
      name: "recipe_equipment_recipe_id_fkey",
      columns: [t.recipeId],
      foreignColumns: [recipe.recipeId],
    }).onDelete("cascade"),
    foreignKey({
      name: "recipe_equipment_equipment_id_fkey",
      columns: [t.equipmentId],
      foreignColumns: [masterEquipment.equipmentId],
    }).onDelete("restrict"),
    index("idx_recipe_equipment_reverse").on(t.equipmentId),
  ],
).enableRLS();
