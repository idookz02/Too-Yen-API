import { and, asc, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { db, type Executor } from "../../../db";
import {
  comment,
  cookingStep,
  ingredient,
  masterCategory,
  masterCookingMethod,
  masterEquipment,
  masterSkillLevel,
  masterTier,
  recipe,
  recipeCookingMethod,
  recipeEquipment,
  recipeFavorite,
  recipeIngredient,
  recipeLike,
  recipeMedia,
  unit,
  users,
} from "../../../db/schema";
import type { RecipeSort } from "../dto/recipes.dto";
import { badRequest } from "../../../shared/utils/errors";

export type RecipeRow = typeof recipe.$inferSelect;
export type MediaRow = typeof recipeMedia.$inferSelect;

export type CardRow = {
  recipeId: number;
  recipeName: string | null;
  status: string;
  publishedAt: Date | null;
  authorId: number;
  authorName: string;
  tierName: string | null;
  coverPath: string | null;
  likeCount: number;
  favoriteCount: number;
  commentCount: number;
  likedByMe: boolean;
  favoritedByMe: boolean;
};

/** id-first (dropdown) or name (new → find-or-created). At least one of
 *  ingredient_id/name; id wins when both present. Unit likewise, but optional. */
export type IngredientInput = {
  ingredient_id?: number;
  name?: string;
  amount?: number;
  unit_id?: number;
  unit_name?: string;
};
/** id-first (dropdown) or name (new → find-or-created); id wins, at least one. */
export type EquipmentInput = { equipment_id?: number; name?: string };
export type StepInput = {
  step_number: number;
  instruction: string;
  duration_minutes?: number;
};

/** Counts + field presence used by the publish/integrity checks. */
export type Completeness = {
  row: RecipeRow;
  equipmentCount: number;
  cookingMethodCount: number;
  ingredientCount: number;
  stepCount: number;
  hasCover: boolean;
};

// correlated subqueries shared by feed/detail card selects
const likeCountSql = sql<number>`(select count(*) from ${recipeLike} rl where rl.recipe_id = ${recipe.recipeId})`.mapWith(Number);
const favoriteCountSql = sql<number>`(select count(*) from recipe_favorite rf where rf.recipe_id = ${recipe.recipeId})`.mapWith(Number);
const commentCountSql = sql<number>`(select count(*) from ${comment} c where c.recipe_id = ${recipe.recipeId} and c.is_deleted = false)`.mapWith(Number);
const coverPathSql = sql<string | null>`(select rm.object_path from ${recipeMedia} rm where rm.recipe_id = ${recipe.recipeId} and rm.is_cover limit 1)`;
const likedByMeSql = (userId: number) =>
  sql<boolean>`exists(select 1 from ${recipeLike} rl where rl.recipe_id = ${recipe.recipeId} and rl.user_id = ${userId})`;
const favoritedByMeSql = (userId: number) =>
  sql<boolean>`exists(select 1 from recipe_favorite rf where rf.recipe_id = ${recipe.recipeId} and rf.user_id = ${userId})`;

/** Shared card projection — also reused by the search module. */
export const cardSelect = (userId: number) => ({
  recipeId: recipe.recipeId,
  recipeName: recipe.recipeName,
  status: recipe.status,
  publishedAt: recipe.publishedAt,
  authorId: users.userId,
  authorName: users.displayName,
  tierName: masterTier.name,
  coverPath: coverPathSql,
  likeCount: likeCountSql,
  favoriteCount: favoriteCountSql,
  commentCount: commentCountSql,
  likedByMe: likedByMeSql(userId),
  favoritedByMe: favoritedByMeSql(userId),
});

export const SORT_ORDER: Record<RecipeSort, SQL[]> = {
  newest: [desc(recipe.publishedAt)],
  most_liked: [desc(likeCountSql), desc(recipe.publishedAt)],
  most_favorited: [desc(favoriteCountSql), desc(recipe.publishedAt)],
};

export class RecipesRepository {
  /** Run repo calls inside one transaction (repositories accept the tx as Executor). */
  async transaction<T>(fn: (tx: Executor) => Promise<T>): Promise<T> {
    return db.transaction((tx) => fn(tx));
  }

  // ===== cards =====

  async listPublishedCards(
    opts: { sort: RecipeSort; limit: number; offset: number },
    currentUserId: number,
    executor: Executor = db,
  ): Promise<CardRow[]> {
    return executor
      .select(cardSelect(currentUserId))
      .from(recipe)
      .innerJoin(users, eq(recipe.userId, users.userId))
      .leftJoin(masterTier, eq(users.tierId, masterTier.tierId))
      .where(eq(recipe.status, "published"))
      .orderBy(...SORT_ORDER[opts.sort])
      .limit(opts.limit)
      .offset(opts.offset);
  }

  async countPublished(executor: Executor = db): Promise<number> {
    const [row] = await executor
      .select({ total: sql<number>`count(*)`.mapWith(Number) })
      .from(recipe)
      .where(eq(recipe.status, "published"));
    return row?.total ?? 0;
  }

  /** Saved list: favorited posts, latest save first; others' private/draft filtered out (ADR-005). */
  async listFavoritedCards(
    userId: number,
    opts: { limit: number; offset: number },
    executor: Executor = db,
  ): Promise<CardRow[]> {
    return executor
      .select(cardSelect(userId))
      .from(recipeFavorite)
      .innerJoin(recipe, eq(recipeFavorite.recipeId, recipe.recipeId))
      .innerJoin(users, eq(recipe.userId, users.userId))
      .leftJoin(masterTier, eq(users.tierId, masterTier.tierId))
      .where(
        and(
          eq(recipeFavorite.userId, userId),
          or(eq(recipe.status, "published"), eq(recipe.userId, userId)),
        ),
      )
      .orderBy(desc(recipeFavorite.createdAt))
      .limit(opts.limit)
      .offset(opts.offset);
  }

  async countFavorited(userId: number, executor: Executor = db): Promise<number> {
    const [row] = await executor
      .select({ total: sql<number>`count(*)`.mapWith(Number) })
      .from(recipeFavorite)
      .innerJoin(recipe, eq(recipeFavorite.recipeId, recipe.recipeId))
      .where(
        and(
          eq(recipeFavorite.userId, userId),
          or(eq(recipe.status, "published"), eq(recipe.userId, userId)),
        ),
      );
    return row?.total ?? 0;
  }

  /** Profile lists: own recipes by status. Drafts sort by last edit, posts by publish date. */
  async listOwnCards(
    userId: number,
    statuses: string[],
    orderBy: "updated" | "published",
    opts: { limit: number; offset: number },
    executor: Executor = db,
  ): Promise<CardRow[]> {
    return executor
      .select(cardSelect(userId))
      .from(recipe)
      .innerJoin(users, eq(recipe.userId, users.userId))
      .leftJoin(masterTier, eq(users.tierId, masterTier.tierId))
      .where(and(eq(recipe.userId, userId), inArray(recipe.status, statuses)))
      .orderBy(orderBy === "updated" ? desc(recipe.updatedAt) : desc(recipe.publishedAt))
      .limit(opts.limit)
      .offset(opts.offset);
  }

  async countOwn(
    userId: number,
    statuses: string[],
    executor: Executor = db,
  ): Promise<number> {
    const [row] = await executor
      .select({ total: sql<number>`count(*)`.mapWith(Number) })
      .from(recipe)
      .where(and(eq(recipe.userId, userId), inArray(recipe.status, statuses)));
    return row?.total ?? 0;
  }

  async findCardById(
    recipeId: number,
    currentUserId: number,
    executor: Executor = db,
  ): Promise<CardRow | null> {
    const [row] = await executor
      .select(cardSelect(currentUserId))
      .from(recipe)
      .innerJoin(users, eq(recipe.userId, users.userId))
      .leftJoin(masterTier, eq(users.tierId, masterTier.tierId))
      .where(eq(recipe.recipeId, recipeId))
      .limit(1);
    return row ?? null;
  }

  // ===== rows & detail parts =====

  async findRow(recipeId: number, executor: Executor = db): Promise<RecipeRow | null> {
    const [row] = await executor
      .select()
      .from(recipe)
      .where(eq(recipe.recipeId, recipeId))
      .limit(1);
    return row ?? null;
  }

  async findDetailParts(recipeId: number, executor: Executor = db) {
    const [masters] = await executor
      .select({
        skillLevelId: masterSkillLevel.skillLevelId,
        skillLevelName: masterSkillLevel.name,
        categoryId: masterCategory.categoryId,
        categoryName: masterCategory.name,
      })
      .from(recipe)
      .leftJoin(masterSkillLevel, eq(recipe.skillLevelId, masterSkillLevel.skillLevelId))
      .leftJoin(masterCategory, eq(recipe.categoryId, masterCategory.categoryId))
      .where(eq(recipe.recipeId, recipeId))
      .limit(1);

    const cookingMethods = await executor
      .select({ id: masterCookingMethod.cookingMethodId, name: masterCookingMethod.name })
      .from(recipeCookingMethod)
      .innerJoin(
        masterCookingMethod,
        eq(recipeCookingMethod.cookingMethodId, masterCookingMethod.cookingMethodId),
      )
      .where(eq(recipeCookingMethod.recipeId, recipeId))
      .orderBy(asc(masterCookingMethod.name));

    const equipment = await executor
      .select({ id: masterEquipment.equipmentId, name: masterEquipment.name })
      .from(recipeEquipment)
      .innerJoin(masterEquipment, eq(recipeEquipment.equipmentId, masterEquipment.equipmentId))
      .where(eq(recipeEquipment.recipeId, recipeId))
      .orderBy(asc(masterEquipment.name));

    const ingredients = await executor
      .select({
        ingredientId: recipeIngredient.ingredientId,
        name: ingredient.name,
        amount: recipeIngredient.amount,
        unitId: unit.unitId,
        unitName: unit.name,
        sortOrder: recipeIngredient.sortOrder,
      })
      .from(recipeIngredient)
      .innerJoin(ingredient, eq(recipeIngredient.ingredientId, ingredient.ingredientId))
      .leftJoin(unit, eq(recipeIngredient.unitId, unit.unitId))
      .where(eq(recipeIngredient.recipeId, recipeId))
      .orderBy(asc(recipeIngredient.sortOrder));

    const steps = await executor
      .select({
        stepNumber: cookingStep.stepNumber,
        instruction: cookingStep.instruction,
        durationMinutes: cookingStep.durationMinutes,
        imagePath: cookingStep.imagePath,
      })
      .from(cookingStep)
      .where(eq(cookingStep.recipeId, recipeId))
      .orderBy(asc(cookingStep.stepNumber));

    const media = await executor
      .select()
      .from(recipeMedia)
      .where(eq(recipeMedia.recipeId, recipeId))
      .orderBy(asc(recipeMedia.sortOrder), asc(recipeMedia.mediaId));

    return { masters: masters ?? null, cookingMethods, equipment, ingredients, steps, media };
  }

  // ===== create / update =====

  async insertRecipe(
    input: typeof recipe.$inferInsert,
    executor: Executor = db,
  ): Promise<RecipeRow> {
    const [created] = await executor.insert(recipe).values(input).returning();
    if (!created) throw new Error("insertRecipe returned no row");
    return created;
  }

  async updateRecipe(
    recipeId: number,
    patch: Partial<typeof recipe.$inferInsert>,
    executor: Executor = db,
  ): Promise<void> {
    await executor
      .update(recipe)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(recipe.recipeId, recipeId));
  }

  /** find-or-create by lower(name) — ADR-001. Race-safe via ON CONFLICT DO NOTHING + re-read.
   *  A soft-deleted ingredient is reactivated on reuse (admin master path, ADR-003). */
  private async findOrCreateIngredient(name: string, executor: Executor): Promise<number> {
    const byName = () =>
      executor
        .select({ id: ingredient.ingredientId, isActive: ingredient.isActive })
        .from(ingredient)
        .where(sql`lower(${ingredient.name}) = lower(${name})`)
        .limit(1);
    const [existing] = await byName();
    if (existing) {
      if (!existing.isActive) {
        await executor
          .update(ingredient)
          .set({ isActive: true })
          .where(eq(ingredient.ingredientId, existing.id));
      }
      return existing.id;
    }
    const [inserted] = await executor
      .insert(ingredient)
      .values({ name })
      .onConflictDoNothing()
      .returning({ id: ingredient.ingredientId });
    if (inserted) return inserted.id;
    const [again] = await byName();
    if (!again) throw new Error(`findOrCreateIngredient failed for "${name}"`);
    return again.id;
  }

  /** find-or-create by lower(name) — ADR-007. A soft-deleted unit is
   *  reactivated on reuse, mirroring the admin master path (ADR-003). */
  private async findOrCreateUnit(name: string, executor: Executor): Promise<number> {
    const byName = () =>
      executor
        .select({ id: unit.unitId, isActive: unit.isActive })
        .from(unit)
        .where(sql`lower(${unit.name}) = lower(${name})`)
        .limit(1);
    const [existing] = await byName();
    if (existing) {
      if (!existing.isActive) {
        await executor.update(unit).set({ isActive: true }).where(eq(unit.unitId, existing.id));
      }
      return existing.id;
    }
    const [inserted] = await executor
      .insert(unit)
      .values({ name })
      .onConflictDoNothing()
      .returning({ id: unit.unitId });
    if (inserted) return inserted.id;
    const [again] = await byName();
    if (!again) throw new Error(`findOrCreateUnit failed for "${name}"`);
    return again.id;
  }

  /** find-or-create by lower(name), mirroring the ingredient path (ADR-003).
   *  Admin dedupes equipment case-insensitively at the app level too. */
  private async findOrCreateEquipment(name: string, executor: Executor): Promise<number> {
    const byName = () =>
      executor
        .select({ id: masterEquipment.equipmentId, isActive: masterEquipment.isActive })
        .from(masterEquipment)
        .where(sql`lower(${masterEquipment.name}) = lower(${name})`)
        .limit(1);
    const [existing] = await byName();
    if (existing) {
      if (!existing.isActive) {
        await executor
          .update(masterEquipment)
          .set({ isActive: true })
          .where(eq(masterEquipment.equipmentId, existing.id));
      }
      return existing.id;
    }
    const [inserted] = await executor
      .insert(masterEquipment)
      .values({ name })
      .onConflictDoNothing()
      .returning({ id: masterEquipment.equipmentId });
    if (inserted) return inserted.id;
    const [again] = await byName();
    if (!again) throw new Error(`findOrCreateEquipment failed for "${name}"`);
    return again.id;
  }

  /** Resolve a master id from a dropdown pick, reactivating a soft-deleted row
   *  (ADR-003). A not-found id is a 400 (client chose this over 404). */
  private async requireActiveId(
    id: number,
    table: typeof ingredient | typeof unit | typeof masterEquipment,
    idCol:
      | typeof ingredient.ingredientId
      | typeof unit.unitId
      | typeof masterEquipment.equipmentId,
    label: string,
    executor: Executor,
  ): Promise<number> {
    const [row] = await executor
      .select({ id: idCol, isActive: table.isActive })
      .from(table)
      .where(eq(idCol, id))
      .limit(1);
    if (!row) throw badRequest(`${label} ${id} not found`, "VALIDATION_ERROR");
    if (!row.isActive) {
      await executor.update(table).set({ isActive: true }).where(eq(idCol, row.id));
    }
    return row.id;
  }

  /** id wins; else find-or-create by name; else 400 (an ingredient needs one). */
  private async resolveIngredientId(item: IngredientInput, executor: Executor): Promise<number> {
    if (item.ingredient_id != null) {
      return this.requireActiveId(
        item.ingredient_id,
        ingredient,
        ingredient.ingredientId,
        "ingredient_id",
        executor,
      );
    }
    if (item.name) return this.findOrCreateIngredient(item.name, executor);
    throw badRequest("Each ingredient needs an ingredient_id or a name", "VALIDATION_ERROR");
  }

  /** id wins; else find-or-create by name; else 400 (equipment needs one). */
  private async resolveEquipmentId(item: EquipmentInput, executor: Executor): Promise<number> {
    if (item.equipment_id != null) {
      return this.requireActiveId(
        item.equipment_id,
        masterEquipment,
        masterEquipment.equipmentId,
        "equipment_id",
        executor,
      );
    }
    if (item.name) return this.findOrCreateEquipment(item.name, executor);
    throw badRequest("Each equipment needs an equipment_id or a name", "VALIDATION_ERROR");
  }

  /** id wins; else find-or-create by name; else null (unit is optional). */
  private async resolveUnitId(item: IngredientInput, executor: Executor): Promise<number | null> {
    if (item.unit_id != null) {
      return this.requireActiveId(item.unit_id, unit, unit.unitId, "unit_id", executor);
    }
    if (item.unit_name) return this.findOrCreateUnit(item.unit_name, executor);
    return null;
  }

  /** Replace the whole ingredient set (doc: replace-set semantics). */
  async replaceIngredients(
    recipeId: number,
    items: IngredientInput[],
    executor: Executor = db,
  ): Promise<void> {
    await executor.delete(recipeIngredient).where(eq(recipeIngredient.recipeId, recipeId));
    const seen = new Set<number>();
    let sortOrder = 0;
    for (const item of items) {
      // resolve BEFORE the dedupe so an id and a name that map to the same master
      // row collapse to one (recipe_ingredient PK is recipe+ingredient)
      const ingredientId = await this.resolveIngredientId(item, executor);
      if (seen.has(ingredientId)) continue;
      seen.add(ingredientId);
      sortOrder += 1;
      await executor.insert(recipeIngredient).values({
        recipeId,
        ingredientId,
        amount: item.amount != null ? String(item.amount) : null,
        unitId: await this.resolveUnitId(item, executor),
        sortOrder,
      });
    }
  }

  /**
   * Replace the whole step set. Existing step images are preserved by
   * step_number; returns storage paths of images whose steps were removed
   * (caller deletes the files after commit).
   */
  async replaceSteps(
    recipeId: number,
    steps: StepInput[],
    executor: Executor = db,
  ): Promise<string[]> {
    const existing = await executor
      .select({ stepNumber: cookingStep.stepNumber, imagePath: cookingStep.imagePath })
      .from(cookingStep)
      .where(eq(cookingStep.recipeId, recipeId));
    const imageByStep = new Map(existing.map((s) => [s.stepNumber, s.imagePath]));

    await executor.delete(cookingStep).where(eq(cookingStep.recipeId, recipeId));
    for (const s of steps) {
      await executor.insert(cookingStep).values({
        recipeId,
        stepNumber: s.step_number,
        instruction: s.instruction,
        durationMinutes: s.duration_minutes ?? null,
        imagePath: imageByStep.get(s.step_number) ?? null,
      });
    }

    const kept = new Set(steps.map((s) => s.step_number));
    return existing
      .filter((s) => !kept.has(s.stepNumber) && s.imagePath != null)
      .map((s) => s.imagePath as string);
  }

  async replaceEquipment(
    recipeId: number,
    items: EquipmentInput[],
    executor: Executor = db,
  ): Promise<void> {
    await executor.delete(recipeEquipment).where(eq(recipeEquipment.recipeId, recipeId));
    const seen = new Set<number>();
    for (const item of items) {
      // resolve BEFORE the dedupe so an id and a name mapping to the same master
      // row collapse to one (recipe_equipment PK is recipe+equipment)
      const equipmentId = await this.resolveEquipmentId(item, executor);
      seen.add(equipmentId);
    }
    if (seen.size > 0) {
      await executor
        .insert(recipeEquipment)
        .values([...seen].map((equipmentId) => ({ recipeId, equipmentId })));
    }
  }

  /** Replace the whole cooking-method set (ids only; deduped). */
  async replaceCookingMethods(
    recipeId: number,
    cookingMethodIds: number[],
    executor: Executor = db,
  ): Promise<void> {
    await executor
      .delete(recipeCookingMethod)
      .where(eq(recipeCookingMethod.recipeId, recipeId));
    const seen = new Set<number>();
    for (const id of cookingMethodIds) {
      const cookingMethodId = await this.requireActiveCookingMethodId(id, executor);
      seen.add(cookingMethodId);
    }
    if (seen.size > 0) {
      await executor
        .insert(recipeCookingMethod)
        .values([...seen].map((cookingMethodId) => ({ recipeId, cookingMethodId })));
    }
  }

  /** A cooking method is master-only (no free-text create): id must exist +
   *  active. A not-found id is a 400; a soft-deleted one is reactivated (ADR-003). */
  private async requireActiveCookingMethodId(
    id: number,
    executor: Executor,
  ): Promise<number> {
    const [row] = await executor
      .select({ id: masterCookingMethod.cookingMethodId, isActive: masterCookingMethod.isActive })
      .from(masterCookingMethod)
      .where(eq(masterCookingMethod.cookingMethodId, id))
      .limit(1);
    if (!row) throw badRequest(`cooking_method_id ${id} not found`, "VALIDATION_ERROR");
    if (!row.isActive) {
      await executor
        .update(masterCookingMethod)
        .set({ isActive: true })
        .where(eq(masterCookingMethod.cookingMethodId, row.id));
    }
    return row.id;
  }

  // ===== completeness (publish + integrity guards) =====

  async getCompleteness(recipeId: number, executor: Executor = db): Promise<Completeness | null> {
    const row = await this.findRow(recipeId, executor);
    if (!row) return null;
    const [counts] = await executor
      .select({
        equipmentCount: sql<number>`(select count(*) from ${recipeEquipment} re where re.recipe_id = ${recipeId})`.mapWith(Number),
        cookingMethodCount: sql<number>`(select count(*) from ${recipeCookingMethod} rcm where rcm.recipe_id = ${recipeId})`.mapWith(Number),
        ingredientCount: sql<number>`(select count(*) from ${recipeIngredient} ri where ri.recipe_id = ${recipeId})`.mapWith(Number),
        stepCount: sql<number>`(select count(*) from ${cookingStep} cs where cs.recipe_id = ${recipeId})`.mapWith(Number),
        hasCover: sql<boolean>`exists(select 1 from ${recipeMedia} rm where rm.recipe_id = ${recipeId} and rm.is_cover)`,
      })
      .from(sql`(select 1) as one`);
    return { row, ...counts! };
  }

  // ===== delete =====

  /** Storage paths to remove after the row cascade (ADR-009 cleanup). */
  async collectStoragePaths(recipeId: number, executor: Executor = db) {
    const media = await executor
      .select({ objectPath: recipeMedia.objectPath })
      .from(recipeMedia)
      .where(eq(recipeMedia.recipeId, recipeId));
    const steps = await executor
      .select({ imagePath: cookingStep.imagePath })
      .from(cookingStep)
      .where(eq(cookingStep.recipeId, recipeId));
    const comments = await executor
      .select({ imagePath: comment.imagePath })
      .from(comment)
      .where(eq(comment.recipeId, recipeId));
    return {
      recipeMedia: [
        ...media.map((m) => m.objectPath),
        ...steps.flatMap((s) => (s.imagePath ? [s.imagePath] : [])),
      ],
      commentImages: comments.flatMap((c) => (c.imagePath ? [c.imagePath] : [])),
    };
  }

  async deleteRecipe(recipeId: number, executor: Executor = db): Promise<void> {
    await executor.delete(recipe).where(eq(recipe.recipeId, recipeId));
  }

  // ===== media =====

  async countVideos(recipeId: number, executor: Executor = db): Promise<number> {
    const [row] = await executor
      .select({ total: sql<number>`count(*)`.mapWith(Number) })
      .from(recipeMedia)
      .where(and(eq(recipeMedia.recipeId, recipeId), eq(recipeMedia.mediaType, "video")));
    return row?.total ?? 0;
  }

  async unsetCover(recipeId: number, executor: Executor = db): Promise<void> {
    await executor
      .update(recipeMedia)
      .set({ isCover: false })
      .where(and(eq(recipeMedia.recipeId, recipeId), eq(recipeMedia.isCover, true)));
  }

  async insertMedia(
    input: typeof recipeMedia.$inferInsert,
    executor: Executor = db,
  ): Promise<MediaRow> {
    const [created] = await executor.insert(recipeMedia).values(input).returning();
    if (!created) throw new Error("insertMedia returned no row");
    return created;
  }

  /** The recipe's single video (VIDEO_LIMIT caps at one), or null. */
  async findVideo(recipeId: number, executor: Executor = db): Promise<MediaRow | null> {
    const [row] = await executor
      .select()
      .from(recipeMedia)
      .where(and(eq(recipeMedia.recipeId, recipeId), eq(recipeMedia.mediaType, "video")))
      .limit(1);
    return row ?? null;
  }

  async findMedia(mediaId: number, executor: Executor = db): Promise<MediaRow | null> {
    const [row] = await executor
      .select()
      .from(recipeMedia)
      .where(eq(recipeMedia.mediaId, mediaId))
      .limit(1);
    return row ?? null;
  }

  async deleteMedia(mediaId: number, executor: Executor = db): Promise<void> {
    await executor.delete(recipeMedia).where(eq(recipeMedia.mediaId, mediaId));
  }

  // ===== step image =====

  async findStep(recipeId: number, stepNumber: number, executor: Executor = db) {
    const [row] = await executor
      .select()
      .from(cookingStep)
      .where(and(eq(cookingStep.recipeId, recipeId), eq(cookingStep.stepNumber, stepNumber)))
      .limit(1);
    return row ?? null;
  }

  async updateStepImage(
    stepId: number,
    imagePath: string,
    executor: Executor = db,
  ): Promise<void> {
    await executor
      .update(cookingStep)
      .set({ imagePath })
      .where(eq(cookingStep.stepId, stepId));
  }
}

export const recipesRepository = new RecipesRepository();
