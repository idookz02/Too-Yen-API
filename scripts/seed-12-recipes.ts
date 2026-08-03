import { createClient } from "@supabase/supabase-js";
import { db } from "../src/db";
import { users, recipe, recipeMedia, cookingStep, recipeIngredient, recipeEquipment, ingredient, unit, masterEquipment, masterSkillLevel } from "../src/db/schema";
import { env } from "../src/config/environment";
import { BUCKETS } from "../src/shared/services/storage.service";
import sharp from "sharp";
import { eq, sql } from "drizzle-orm";

const client = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

async function downloadImage(tags: string): Promise<{ buffer: Buffer; contentType: string }> {
  const url = `https://loremflickr.com/800/600/${tags}`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch ${url}`);
    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const contentType = res.headers.get("content-type") || "image/jpeg";
    return { buffer, contentType };
  } catch (err) {
    console.warn(`[WARN] Falling back for ${tags}`);
    // Fallback to a plain grey image or another reliable source if loremflickr fails
    const res = await fetch("https://loremflickr.com/800/600/food");
    const arrayBuffer = await res.arrayBuffer();
    return { buffer: Buffer.from(arrayBuffer), contentType: "image/jpeg" };
  }
}

async function uploadToSupabase(recipeId: number, buffer: Buffer, contentType: string, ext: string): Promise<string> {
  const uuid = crypto.randomUUID();
  const path = `${recipeId}/${uuid}.${ext}`;
  const { data, error } = await client.storage
    .from(BUCKETS.recipeMedia)
    .upload(path, buffer, { contentType, upsert: true });

  if (error) throw error;
  return data.path;
}

const VIDEO_URL = "https://www.w3schools.com/html/mov_bbb.mp4";

const RECIPES_TO_SEED = [
  {
    title: "Authentic Pad Thai",
    desc: "A classic Thai stir-fried noodle dish with sweet, savory, and tangy flavors.",
    prepTime: 15, cookTime: 15, servings: 2, difficulty: "medium",
    tags: "padthai,noodles",
    ingredients: [{ n: "Rice Noodles", a: 200, u: "g" }, { n: "Shrimp", a: 150, u: "g" }, { n: "Tofu", a: 100, u: "g" }],
    equipment: ["Wok", "Spatula"],
    steps: [
      { text: "Soak the rice noodles in warm water until pliable.", tags: "ricenoodles,soaking" },
      { text: "Stir-fry tofu, shrimp, and eggs in the wok.", tags: "stirfry,shrimp" },
      { text: "Add noodles and Pad Thai sauce, toss well.", tags: "padthai,cooking" },
      { text: "Serve with crushed peanuts and a lime wedge.", tags: "padthai,plated" }
    ]
  },
  {
    title: "Margherita Pizza",
    desc: "Simple, classic Italian pizza with fresh tomatoes, mozzarella, and basil.",
    prepTime: 20, cookTime: 10, servings: 2, difficulty: "medium",
    tags: "pizza,margherita",
    ingredients: [{ n: "Pizza Dough", a: 1, u: "piece" }, { n: "Tomato Sauce", a: 100, u: "ml" }, { n: "Mozzarella", a: 150, u: "g" }, { n: "Basil", a: 1, u: "bunch" }],
    equipment: ["Oven", "Baking Sheet"],
    steps: [
      { text: "Stretch the pizza dough onto a baking sheet.", tags: "pizzadough,kitchen" },
      { text: "Spread a thin layer of tomato sauce over the dough.", tags: "tomatosauce,pizza" },
      { text: "Add sliced mozzarella and fresh basil leaves.", tags: "mozzarella,basil" },
      { text: "Bake at 250°C for 10 minutes until crust is golden.", tags: "baking,pizza" }
    ]
  },
  {
    title: "Chicken Tikka Masala",
    desc: "Creamy, spiced curry with tender chunks of marinated chicken.",
    prepTime: 30, cookTime: 40, servings: 4, difficulty: "hard",
    tags: "chickentikkamasala,curry",
    ingredients: [{ n: "Chicken Breast", a: 500, u: "g" }, { n: "Yogurt", a: 200, u: "ml" }, { n: "Tomato Paste", a: 3, u: "tbsp" }],
    equipment: ["Saucepan", "Cutting Board"],
    steps: [
      { text: "Marinate chicken in yogurt and spices for 30 mins.", tags: "marinate,chicken" },
      { text: "Grill or pan-fry the chicken until browned.", tags: "grilling,chicken" },
      { text: "Simmer tomato paste and cream to create the masala sauce.", tags: "currysauce,cooking" },
      { text: "Add chicken to sauce and simmer for 15 mins. Serve with rice.", tags: "chickentikkamasala,plated" }
    ]
  },
  {
    title: "Spicy Tuna Sushi Rolls",
    desc: "Fresh and spicy tuna rolled in sushi rice and seaweed.",
    prepTime: 30, cookTime: 20, servings: 2, difficulty: "hard",
    tags: "sushi,spicytuna",
    ingredients: [{ n: "Sushi Rice", a: 200, u: "g" }, { n: "Tuna", a: 150, u: "g" }, { n: "Nori", a: 2, u: "piece" }],
    equipment: ["Knife", "Cutting Board"],
    steps: [
      { text: "Cook and season the sushi rice with vinegar.", tags: "sushirice,prep" },
      { text: "Chop tuna and mix with spicy mayo.", tags: "rawtuna,chopping" },
      { text: "Spread rice on nori, add tuna, and roll tightly.", tags: "sushiroll,making" },
      { text: "Slice into bite-sized pieces and serve.", tags: "sushi,plated" }
    ]
  },
  {
    title: "Classic Beef Tacos",
    desc: "Crispy taco shells filled with seasoned ground beef and fresh toppings.",
    prepTime: 10, cookTime: 15, servings: 3, difficulty: "easy",
    tags: "tacos,beef",
    ingredients: [{ n: "Ground Beef", a: 300, u: "g" }, { n: "Taco Shells", a: 6, u: "piece" }, { n: "Cheddar Cheese", a: 100, u: "g" }],
    equipment: ["Frying Pan", "Spatula"],
    steps: [
      { text: "Brown the ground beef in a skillet.", tags: "groundbeef,skillet" },
      { text: "Add taco seasoning and a splash of water, simmer.", tags: "seasoning,beef" },
      { text: "Warm the taco shells in the oven.", tags: "tacoshells,warming" },
      { text: "Assemble tacos with beef, cheese, and lettuce.", tags: "tacos,plated" }
    ]
  },
  {
    title: "Caesar Salad",
    desc: "Crisp romaine lettuce with homemade croutons and classic Caesar dressing.",
    prepTime: 15, cookTime: 5, servings: 2, difficulty: "easy",
    tags: "caesarsalad,salad",
    ingredients: [{ n: "Romaine Lettuce", a: 1, u: "bunch" }, { n: "Croutons", a: 50, u: "g" }, { n: "Parmesan Cheese", a: 30, u: "g" }],
    equipment: ["Mixing Bowl", "Knife"],
    steps: [
      { text: "Wash and chop the romaine lettuce.", tags: "romaine,washing" },
      { text: "Prepare the Caesar dressing with garlic, anchovies, and egg yolks.", tags: "dressing,whisking" },
      { text: "Toss the lettuce with dressing and croutons.", tags: "salad,tossing" },
      { text: "Top with shaved Parmesan and serve immediately.", tags: "caesarsalad,plated" }
    ]
  },
  {
    title: "French Onion Soup",
    desc: "Rich beef broth with caramelized onions, topped with cheesy bread.",
    prepTime: 15, cookTime: 60, servings: 4, difficulty: "medium",
    tags: "frenchonionsoup,soup",
    ingredients: [{ n: "Onions", a: 4, u: "piece" }, { n: "Beef Broth", a: 1, u: "l" }, { n: "Gruyere Cheese", a: 150, u: "g" }],
    equipment: ["Saucepan", "Oven"],
    steps: [
      { text: "Thinly slice the onions.", tags: "slicing,onions" },
      { text: "Caramelize the onions in butter slowly over low heat for 45 mins.", tags: "caramelizedonions,pan" },
      { text: "Add beef broth and simmer.", tags: "beefbroth,soup" },
      { text: "Ladle into bowls, top with bread and cheese, and broil until bubbly.", tags: "frenchonionsoup,baking" }
    ]
  },
  {
    title: "Fluffy Buttermilk Pancakes",
    desc: "Light and fluffy pancakes served with butter and maple syrup.",
    prepTime: 10, cookTime: 15, servings: 2, difficulty: "easy",
    tags: "pancakes,breakfast",
    ingredients: [{ n: "Flour", a: 200, u: "g" }, { n: "Buttermilk", a: 250, u: "ml" }, { n: "Eggs", a: 2, u: "piece" }],
    equipment: ["Mixing Bowl", "Frying Pan", "Spatula"],
    steps: [
      { text: "Whisk together dry and wet ingredients separately.", tags: "whisking,ingredients" },
      { text: "Combine gently without overmixing.", tags: "pancakebatter,bowl" },
      { text: "Pour batter onto a hot, buttered skillet.", tags: "pancakes,skillet" },
      { text: "Flip when bubbles form. Serve with syrup.", tags: "pancakes,plated" }
    ]
  },
  {
    title: "Chewy Chocolate Chip Cookies",
    desc: "The ultimate soft and chewy cookies packed with chocolate chips.",
    prepTime: 15, cookTime: 12, servings: 6, difficulty: "easy",
    tags: "chocolatechipcookies,baking",
    ingredients: [{ n: "Flour", a: 250, u: "g" }, { n: "Chocolate Chips", a: 200, u: "g" }, { n: "Butter", a: 150, u: "g" }],
    equipment: ["Mixing Bowl", "Oven", "Baking Sheet"],
    steps: [
      { text: "Cream butter and sugar until light and fluffy.", tags: "creaming,butter" },
      { text: "Mix in eggs, vanilla, and dry ingredients.", tags: "cookiedough,mixing" },
      { text: "Fold in chocolate chips and scoop onto a baking sheet.", tags: "chocolatechips,dough" },
      { text: "Bake at 180°C for 10-12 minutes.", tags: "cookies,baking" }
    ]
  },
  {
    title: "Vegan Quinoa Buddha Bowl",
    desc: "A healthy, vibrant bowl full of roasted veggies, quinoa, and tahini dressing.",
    prepTime: 15, cookTime: 25, servings: 1, difficulty: "easy",
    tags: "buddhabowl,vegan",
    ingredients: [{ n: "Quinoa", a: 100, u: "g" }, { n: "Sweet Potato", a: 1, u: "piece" }, { n: "Chickpeas", a: 100, u: "g" }],
    equipment: ["Oven", "Saucepan"],
    steps: [
      { text: "Cook quinoa in boiling water until fluffy.", tags: "quinoa,cooking" },
      { text: "Roast sweet potatoes and chickpeas in the oven with spices.", tags: "roasting,vegetables" },
      { text: "Prepare a quick tahini lemon dressing.", tags: "tahinidressing,bowl" },
      { text: "Assemble the bowl and drizzle with dressing.", tags: "buddhabowl,plated" }
    ]
  },
  {
    title: "Steak Frites",
    desc: "A classic French bistro meal: seared steak with crispy french fries.",
    prepTime: 15, cookTime: 20, servings: 2, difficulty: "medium",
    tags: "steak,frites",
    ingredients: [{ n: "Beef Steak", a: 400, u: "g" }, { n: "Potatoes", a: 500, u: "g" }, { n: "Butter", a: 50, u: "g" }],
    equipment: ["Frying Pan", "Knife"],
    steps: [
      { text: "Cut potatoes into fries and fry until crispy.", tags: "frenchfries,frying" },
      { text: "Season the steak generously with salt and pepper.", tags: "steak,seasoning" },
      { text: "Sear steak in a hot skillet with butter and herbs.", tags: "steak,skillet" },
      { text: "Let steak rest, then slice and serve with fries.", tags: "steakfrites,plated" }
    ]
  },
  {
    title: "Iced Matcha Latte",
    desc: "A refreshing and creamy beverage made with premium matcha powder.",
    prepTime: 5, cookTime: 0, servings: 1, difficulty: "easy",
    tags: "matchalatte,drink",
    ingredients: [{ n: "Matcha Powder", a: 2, u: "tsp" }, { n: "Milk", a: 200, u: "ml" }, { n: "Ice", a: 1, u: "cup" }],
    equipment: ["Whisk", "Measuring Cup"],
    steps: [
      { text: "Sift matcha powder into a bowl to prevent clumps.", tags: "matchapowder,sifting" },
      { text: "Whisk vigorously with a small amount of warm water.", tags: "matcha,whisking" },
      { text: "Fill a glass with ice and pour in the milk.", tags: "milk,iceglass" },
      { text: "Pour the whisked matcha over the milk and stir.", tags: "matchalatte,drink" }
    ]
  }
];

async function getOrCreateIngredient(name: string): Promise<number> {
  const existing = await db.select().from(ingredient).where(sql`lower(${ingredient.name}) = lower(${name})`);
  if (existing.length > 0) return existing[0]!.ingredientId;
  const res = await db.insert(ingredient).values({ name }).returning();
  return res[0]!.ingredientId;
}

async function getOrCreateUnit(name: string): Promise<number> {
  const existing = await db.select().from(unit).where(sql`lower(${unit.name}) = lower(${name})`);
  if (existing.length > 0) return existing[0]!.unitId;
  const res = await db.insert(unit).values({ name }).returning();
  return res[0]!.unitId;
}

async function getOrCreateEquipment(name: string): Promise<number> {
  const existing = await db.select().from(masterEquipment).where(sql`lower(${masterEquipment.name}) = lower(${name})`);
  if (existing.length > 0) return existing[0]!.equipmentId;
  const res = await db.insert(masterEquipment).values({ name }).returning();
  return res[0]!.equipmentId;
}

// The recipe table has no free-text difficulty column — it references
// master_skill_level (src/db/schema/recipe.ts), whose seeded names are
// Beginner/Intermediate/Expert — the names actually in the deployed master table.
const SKILL_BY_DIFFICULTY: Record<string, string> = {
  easy: "Beginner",
  medium: "Intermediate",
  hard: "Expert",
};

async function getOrCreateSkillLevel(difficulty: string): Promise<number> {
  const name = SKILL_BY_DIFFICULTY[difficulty] ?? "Beginner";
  const existing = await db
    .select()
    .from(masterSkillLevel)
    .where(sql`lower(${masterSkillLevel.name}) = lower(${name})`);
  if (existing.length > 0) return existing[0]!.skillLevelId;
  const res = await db.insert(masterSkillLevel).values({ name }).returning();
  return res[0]!.skillLevelId;
}

async function downloadVideo(): Promise<Buffer> {
    const res = await fetch(VIDEO_URL);
    const arrayBuffer = await res.arrayBuffer();
    return Buffer.from(arrayBuffer);
}

async function main() {
  console.log("[seed-12] Starting massive seed of 12 recipes...");

  const allUsers = await db.select().from(users);
  if (allUsers.length === 0) throw new Error("No users found to assign recipes to.");

  const videoBuffer = await downloadVideo();

  for (let i = 0; i < RECIPES_TO_SEED.length; i++) {
    const rData = RECIPES_TO_SEED[i]!;
    const user = allUsers[i % allUsers.length]!;
    console.log(`\nInserting Recipe ${i + 1}/12: ${rData.title} for user ${user.username}...`);

    // 1. Insert Recipe
    // Schema has a single cook_time_minutes (ADR-011), so prep + cook are summed.
    // Seeded as published like src/db/seed.ts — drafts never show up in the feed.
    const insertedRecipe = await db.insert(recipe).values({
      userId: user.userId,
      recipeName: rData.title,
      description: rData.desc,
      cookTimeMinutes: rData.prepTime + rData.cookTime,
      servings: rData.servings,
      skillLevelId: await getOrCreateSkillLevel(rData.difficulty),
      status: "published",
      publishedAt: new Date()
    }).returning();
    const recipeId = insertedRecipe[0]!.recipeId;

    // 2. Ingredients
    let ingOrder = 1;
    for (const ing of rData.ingredients) {
      const ingId = await getOrCreateIngredient(ing.n);
      const uId = await getOrCreateUnit(ing.u);
      await db.insert(recipeIngredient).values({
        recipeId,
        ingredientId: ingId,
        amount: ing.a.toString(),
        unitId: uId,
        sortOrder: ingOrder++
      });
    }

    // 3. Equipment
    for (const eqName of rData.equipment) {
      const eqId = await getOrCreateEquipment(eqName);
      await db.insert(recipeEquipment).values({
        recipeId,
        equipmentId: eqId
      });
    }

    // 4. Media (Cover & Video)
    console.log("  Downloading and uploading Cover image...");
    const coverData = await downloadImage(rData.tags);
    const coverWebpBuffer = await sharp(coverData.buffer).webp({ quality: 80 }).toBuffer();
    const coverPath = await uploadToSupabase(recipeId, coverWebpBuffer, "image/webp", "webp");
    await db.insert(recipeMedia).values({
      recipeId,
      mediaType: "image",
      bucket: BUCKETS.recipeMedia,
      objectPath: coverPath
    });

    console.log("  Uploading Video...");
    const videoPath = await uploadToSupabase(recipeId, videoBuffer, "video/mp4", "mp4");
    await db.insert(recipeMedia).values({
      recipeId,
      mediaType: "video",
      bucket: BUCKETS.recipeMedia,
      objectPath: videoPath
    });

    // 5. Cooking Steps
    for (let stepIdx = 0; stepIdx < rData.steps.length; stepIdx++) {
      const stepData = rData.steps[stepIdx]!;
      console.log(`  Step ${stepIdx + 1}: ${stepData.tags}...`);
      const imgData = await downloadImage(stepData.tags);
      const imgWebpBuffer = await sharp(imgData.buffer).webp({ quality: 80 }).toBuffer();
      const imgPath = await uploadToSupabase(recipeId, imgWebpBuffer, "image/webp", "webp");
      
      await db.insert(cookingStep).values({
        recipeId,
        stepNumber: stepIdx + 1,
        instruction: stepData.text,
        imagePath: imgPath
      });
    }
    console.log(`  Completed ${rData.title}!`);
  }

  console.log("\n[seed-12] Finished successfully.");
  process.exit(0);
}

main().catch((err) => {
  console.error("[seed-12] Fatal error:", err);
  process.exit(1);
});
