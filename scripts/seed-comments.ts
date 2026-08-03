import { createClient } from "@supabase/supabase-js";
import { db } from "../src/db";
import { users, recipe, comment } from "../src/db/schema";
import { env } from "../src/config/environment";
import { BUCKETS } from "../src/shared/services/storage.service";
import sharp from "sharp";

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
    const res = await fetch("https://loremflickr.com/800/600/food");
    const arrayBuffer = await res.arrayBuffer();
    return { buffer: Buffer.from(arrayBuffer), contentType: "image/jpeg" };
  }
}

async function uploadToSupabase(userId: number, buffer: Buffer, contentType: string, ext: string): Promise<string> {
  const uuid = crypto.randomUUID();
  const path = `${userId}/${uuid}.${ext}`;
  const { data, error } = await client.storage
    .from(BUCKETS.commentImages)
    .upload(path, buffer, { contentType, upsert: true });

  if (error) throw error;
  return data.path;
}

const COMMENTS_POOL = [
  "Looks absolutely delicious! 🤤",
  "I made this yesterday for dinner, and my family loved it!",
  "Great recipe! So easy to follow.",
  "Can I substitute the oil with butter instead?",
  "This is definitely going into my weekly rotation.",
  "Wow, the flavors were spot on. Highly recommend!",
  "Mine didn't look quite as good as the picture, but it tasted amazing. 😋",
  "Thank you for sharing this! It was a hit.",
  "Tried adding a bit of chili flakes, and it was perfect.",
  "Simple, fast, and incredibly tasty.",
  "10/10 would make again.",
  "The step-by-step instructions were really helpful!"
];

function getRandomInt(min: number, max: number) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function main() {
  console.log("[seed-comments] Starting to seed comments...");

  const allUsers = await db.select().from(users);
  const allRecipes = await db.select().from(recipe);

  if (allUsers.length === 0 || allRecipes.length === 0) {
    throw new Error("Missing users or recipes in the database.");
  }

  let totalComments = 0;

  for (const r of allRecipes) {
    // Generate 2 to 4 comments per recipe
    const numComments = getRandomInt(2, 4);
    
    for (let i = 0; i < numComments; i++) {
      // Pick a random user
      const user = allUsers[getRandomInt(0, allUsers.length - 1)]!;

      // Pick a random comment text
      const text = COMMENTS_POOL[getRandomInt(0, COMMENTS_POOL.length - 1)]!;
      
      let imagePath = null;
      // 30% chance to have an image
      if (Math.random() < 0.3) {
        console.log(`  Downloading comment image for Recipe ${r.recipeId} from user ${user.username}...`);
        const imgData = await downloadImage("food,plate");
        const webpBuffer = await sharp(imgData.buffer).webp({ quality: 80 }).toBuffer();
        imagePath = await uploadToSupabase(user.userId, webpBuffer, "image/webp", "webp");
      }

      await db.insert(comment).values({
        recipeId: r.recipeId,
        userId: user.userId,
        commentText: text,
        imagePath: imagePath
      });
      
      totalComments++;
    }
    console.log(`Seeded ${numComments} comments for Recipe ID ${r.recipeId}`);
  }

  console.log(`\n[seed-comments] Finished successfully! Seeded ${totalComments} comments in total.`);
  process.exit(0);
}

main().catch((err) => {
  console.error("[seed-comments] Fatal error:", err);
  process.exit(1);
});
