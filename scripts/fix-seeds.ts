import { createClient } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { db } from "../src/db";
import { recipe, recipeMedia, cookingStep } from "../src/db/schema";
import { env } from "../src/config/environment";
import { BUCKETS } from "../src/shared/services/storage.service";
import sharp from "sharp";

const client = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

async function downloadFile(url: string): Promise<{ buffer: ArrayBuffer; contentType: string } | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) {
      console.warn(`[WARN] Failed to fetch ${url}: ${res.statusText}`);
      return null;
    }
    const buffer = await res.arrayBuffer();
    const contentType = res.headers.get("content-type") || "application/octet-stream";
    return { buffer, contentType };
  } catch (err) {
    console.warn(`[WARN] Error fetching ${url}:`, err);
    return null;
  }
}

async function uploadToSupabase(recipeId: number, buffer: ArrayBuffer | Buffer, contentType: string, ext: string): Promise<string> {
  const uuid = crypto.randomUUID();
  const path = `${recipeId}/${uuid}.${ext}`;
  const { data, error } = await client.storage
    .from(BUCKETS.recipeMedia)
    .upload(path, buffer, { contentType, upsert: true });

  if (error) throw error;
  return data.path;
}

const FALLBACK_IMAGE = "https://images.unsplash.com/photo-1495521821757-a1efb6729352?q=80&w=1000";

const RECIPE_DATA = [
  {
    nameMatch: "Tom Yum",
    cover: "https://images.unsplash.com/photo-1548943487-a2e4e43b4859?q=80&w=1000",
    video: "https://www.w3schools.com/html/mov_bbb.mp4",
    steps: [
      "https://images.unsplash.com/photo-1596624068595-5eb6819eb754?q=80&w=800",
      "https://images.unsplash.com/photo-1543339308-43e59d6b73a6?q=80&w=800",
      "https://images.unsplash.com/photo-1553621042-f6e147245754?q=80&w=800",
      "https://images.unsplash.com/photo-1627041539213-90cb8c3ff63f?q=80&w=800",
      "https://images.unsplash.com/photo-1548943487-a2e4e43b4859?q=80&w=800",
    ]
  },
  {
    nameMatch: "Carbonara",
    cover: "https://images.unsplash.com/photo-1612874742237-6526221588e3?q=80&w=1000",
    video: "https://www.w3schools.com/html/mov_bbb.mp4",
    steps: [
      "https://images.unsplash.com/photo-1551183053-bf91a1d81141?q=80&w=800",
      "https://images.unsplash.com/photo-1606850239082-ce9ee4927289?q=80&w=800",
      "https://images.unsplash.com/photo-1588165171080-c89acfa5ee83?q=80&w=800",
      "https://images.unsplash.com/photo-1473093295043-cdd812d0e601?q=80&w=800",
      "https://images.unsplash.com/photo-1612874742237-6526221588e3?q=80&w=800",
    ]
  },
  {
    nameMatch: "Salmon",
    cover: "https://images.unsplash.com/photo-1467003909585-2f8a72700288?q=80&w=1000",
    video: "https://www.w3schools.com/html/mov_bbb.mp4",
    steps: [
      "https://images.unsplash.com/photo-1599933353457-4148b1d9c9a5?q=80&w=800",
      "https://images.unsplash.com/photo-1515003197210-e0cd71810b5f?q=80&w=800",
      "https://images.unsplash.com/photo-1543339308-43e59d6b73a6?q=80&w=800",
      "https://images.unsplash.com/photo-1444731961956-2487a6d4e0b9?q=80&w=800",
      "https://images.unsplash.com/photo-1467003909585-2f8a72700288?q=80&w=800"
    ]
  },
  {
    nameMatch: "Burger",
    cover: "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?q=80&w=1000",
    video: "https://www.w3schools.com/html/mov_bbb.mp4",
    steps: [
      "https://images.unsplash.com/photo-1603048297172-c92544798d5e?q=80&w=800",
      "https://images.unsplash.com/photo-1589139851608-f1f3a53e4b77?q=80&w=800",
      "https://images.unsplash.com/photo-1596624068595-5eb6819eb754?q=80&w=800",
      "https://images.unsplash.com/photo-1509440159596-0249088772ff?q=80&w=800",
      "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?q=80&w=800"
    ]
  }
];

async function processImage(buffer: ArrayBuffer): Promise<Buffer> {
  return await sharp(buffer).webp({ quality: 80 }).toBuffer();
}

async function main() {
  console.log("[fix-seeds] Starting realistic media update with WEBP conversion...");

  const allRecipes = await db.select().from(recipe);

  for (const r of allRecipes) {
    const data = RECIPE_DATA.find(d => r.recipeName?.includes(d.nameMatch));
    if (!data) continue;

    console.log(`\nProcessing Recipe: ${r.recipeName} (ID: ${r.recipeId})`);
    
    // 1. Process Media (Cover & Video)
    const medias = await db.select().from(recipeMedia).where(eq(recipeMedia.recipeId, r.recipeId));
    for (const m of medias) {
      const targetUrl = m.mediaType === 'video' ? data.video : data.cover;
      let fileData = await downloadFile(targetUrl);
      if (!fileData) {
        fileData = await downloadFile(FALLBACK_IMAGE);
      }
      if (fileData) {
        let uploadBuffer: Buffer | ArrayBuffer = fileData.buffer;
        let ext = "jpg";
        let contentType = fileData.contentType;
        
        if (m.mediaType === 'video') {
          ext = "mp4";
        } else {
          ext = "webp";
          uploadBuffer = await processImage(fileData.buffer);
          contentType = "image/webp";
        }
        
        const newPath = await uploadToSupabase(Number(r.recipeId), uploadBuffer, contentType, ext);
        await db.update(recipeMedia).set({ objectPath: newPath }).where(eq(recipeMedia.mediaId, m.mediaId));
        console.log(`  Updated ${m.mediaType} media -> ${newPath}`);
      }
    }

    // 2. Process Cooking Steps
    const steps = await db.select().from(cookingStep).where(eq(cookingStep.recipeId, r.recipeId));
    let stepImageIndex = 0;
    for (const s of steps) {
      const stepUrl = data.steps[stepImageIndex % data.steps.length]!;
      let fileData = await downloadFile(stepUrl);
      if (!fileData) {
         fileData = await downloadFile(FALLBACK_IMAGE);
      }
      if (fileData) {
        const uploadBuffer = await processImage(fileData.buffer);
        const newPath = await uploadToSupabase(Number(r.recipeId), uploadBuffer, "image/webp", "webp");
        await db.update(cookingStep).set({ imagePath: newPath }).where(eq(cookingStep.stepId, s.stepId));
        console.log(`  Updated step ${s.stepNumber} image -> ${newPath}`);
      }
      stepImageIndex++;
    }
  }

  console.log("\n[fix-seeds] Finished.");
  process.exit(0);
}

main().catch((err) => {
  console.error("[fix-seeds] Fatal error:", err);
  process.exit(1);
});
