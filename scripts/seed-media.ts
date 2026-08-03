import { createClient } from "@supabase/supabase-js";
import { eq, like } from "drizzle-orm";
import { db } from "../src/db";
import { cookingStep, recipeMedia } from "../src/db/schema";
import { env } from "../src/config/environment";
import { BUCKETS } from "../src/shared/services/storage.service";

const client = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

async function downloadFile(url: string): Promise<{ buffer: ArrayBuffer; contentType: string }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.statusText}`);
  const buffer = await res.arrayBuffer();
  const contentType = res.headers.get("content-type") || "application/octet-stream";
  return { buffer, contentType };
}

async function uploadToSupabase(buffer: ArrayBuffer, contentType: string, ext: string): Promise<string> {
  const uuid = crypto.randomUUID();
  const path = `mock/${uuid}.${ext}`;
  const { data, error } = await client.storage
    .from(BUCKETS.recipeMedia)
    .upload(path, buffer, { contentType, upsert: true });

  if (error) throw error;
  return data.path;
}

async function main() {
  console.log("[seed-media] Starting migration of external URLs to Supabase Storage...");

  // 1. Process recipeMedia
  const mediaRows = await db
    .select()
    .from(recipeMedia)
    .where(like(recipeMedia.objectPath, "http%"));

  console.log(`[seed-media] Found ${mediaRows.length} external recipe_media rows.`);
  for (const row of mediaRows) {
    try {
      console.log(`  Downloading ${row.objectPath}...`);
      const { buffer, contentType } = await downloadFile(row.objectPath);
      const ext = row.mediaType === "video" ? "mp4" : "jpg";
      console.log(`  Uploading as ${ext}...`);
      const newPath = await uploadToSupabase(buffer, contentType, ext);
      
      await db.update(recipeMedia)
        .set({ objectPath: newPath })
        .where(eq(recipeMedia.mediaId, row.mediaId));
      console.log(`  Updated mediaId ${row.mediaId} -> ${newPath}`);
    } catch (err) {
      console.error(`  Error processing mediaId ${row.mediaId}:`, err);
    }
  }

  // 2. Process cookingStep
  const stepRows = await db
    .select()
    .from(cookingStep)
    .where(like(cookingStep.imagePath, "http%"));

  console.log(`[seed-media] Found ${stepRows.length} external cooking_step rows.`);
  for (const row of stepRows) {
    if (!row.imagePath) continue;
    try {
      console.log(`  Downloading ${row.imagePath}...`);
      const { buffer, contentType } = await downloadFile(row.imagePath);
      console.log(`  Uploading as jpg...`);
      const newPath = await uploadToSupabase(buffer, contentType, "jpg");
      
      await db.update(cookingStep)
        .set({ imagePath: newPath })
        .where(eq(cookingStep.stepId, row.stepId));
      console.log(`  Updated stepId ${row.stepId} -> ${newPath}`);
    } catch (err) {
      console.error(`  Error processing stepId ${row.stepId}:`, err);
    }
  }

  console.log("[seed-media] Finished.");
  process.exit(0);
}

main().catch((err) => {
  console.error("[seed-media] Fatal error:", err);
  process.exit(1);
});
