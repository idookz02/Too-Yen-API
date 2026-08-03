import { db } from "../src/db";
import { masterCategory, ingredient, unit, masterEquipment } from "../src/db/schema";
import { sql } from "drizzle-orm";

const CATEGORIES = [
  "Thai", "Italian", "American", "Japanese", "Dessert", "Salad", "Soup", "Breakfast", "Vegan", "Beverage"
];

const INGREDIENTS = [
  "Garlic", "Onion", "Tomato", "Chicken Breast", "Pork", "Beef", "Salmon", "Salt", "Black Pepper", 
  "Sugar", "Olive Oil", "Butter", "Eggs", "Milk", "Flour", "Soy Sauce", "Fish Sauce", "Chili", 
  "Lemon", "Lime", "Coriander", "Basil", "Spaghetti", "Rice"
];

const UNITS = [
  "g", "kg", "ml", "l", "tsp", "tbsp", "cup", "piece", "pinch", "slice", "clove", "bunch", "oz", "lb"
];

const EQUIPMENTS = [
  "Frying Pan", "Saucepan", "Wok", "Oven", "Microwave", "Blender", "Cutting Board", "Knife", 
  "Mixing Bowl", "Whisk", "Spatula", "Tongs", "Measuring Spoons", "Measuring Cup", "Baking Sheet"
];

async function seedMasters() {
  console.log("[seed-masters] Seeding master reference data...");

  // 1. Categories
  for (const name of CATEGORIES) {
    await db.insert(masterCategory)
      .values({ name })
      .onConflictDoNothing({ target: masterCategory.name });
  }
  console.log(`[seed-masters] Seeded ${CATEGORIES.length} categories.`);

  // 2. Ingredients (on conflict by lower(name) based on unique index)
  for (const name of INGREDIENTS) {
    await db.insert(ingredient)
      .values({ name })
      .onConflictDoNothing(); // Unique index covers lower(name)
  }
  console.log(`[seed-masters] Seeded ${INGREDIENTS.length} ingredients.`);

  // 3. Units
  for (const name of UNITS) {
    await db.insert(unit)
      .values({ name })
      .onConflictDoNothing();
  }
  console.log(`[seed-masters] Seeded ${UNITS.length} units.`);

  // 4. Equipments
  for (const name of EQUIPMENTS) {
    await db.insert(masterEquipment)
      .values({ name })
      .onConflictDoNothing();
  }
  console.log(`[seed-masters] Seeded ${EQUIPMENTS.length} equipments.`);

  console.log("[seed-masters] Done.");
  process.exit(0);
}

seedMasters().catch((err) => {
  console.error("[seed-masters] Error:", err);
  process.exit(1);
});
