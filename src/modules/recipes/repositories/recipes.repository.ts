import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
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
  recipeCookProgress,
  recipeEquipment,
  recipeFavorite,
  recipeIngredient,
  recipeLike,
  recipeMedia,
  unit,
  users,
} from "../../../db/schema";
import type { RecipeSort } from "../dto/recipes.dto";
import {
  composeScore,
  DIMENSION_WEIGHT,
  ENGAGEMENT_K,
  FRESHNESS_SCALE_DAYS,
  OWN_SIGNAL_STATUSES,
  SCORE_WEIGHT,
  type AffinityProfile,
  type AffinitySeedRow,
  type AffinitySource,
  type IngredientFrequency,
  type WeightedId,
} from "../recommend";
import { badRequest } from "../../../shared/utils/errors";

export type RecipeRow = typeof recipe.$inferSelect;
export type MediaRow = typeof recipeMedia.$inferSelect;
export type CookProgressRow = typeof recipeCookProgress.$inferSelect;

export type CardRow = {
  recipeId: number;
  recipeName: string | null;
  status: string;
  publishedAt: Date | null;
  authorId: number;
  authorName: string;
  authorAvatarPath: string | null;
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

/** Shared card projection — also reused by the search module. Every raw-SQL
 *  field carries an explicit alias: drizzle requires one before the projection
 *  can be selected from a subquery (the recommended feed does exactly that). */
export const cardSelect = (userId: number) => ({
  recipeId: recipe.recipeId,
  recipeName: recipe.recipeName,
  status: recipe.status,
  publishedAt: recipe.publishedAt,
  authorId: users.userId,
  authorName: users.displayName,
  authorAvatarPath: users.profilePicturePath,
  tierName: masterTier.name,
  coverPath: coverPathSql.as("cover_path"),
  likeCount: likeCountSql.as("like_count"),
  favoriteCount: favoriteCountSql.as("favorite_count"),
  commentCount: commentCountSql.as("comment_count"),
  likedByMe: likedByMeSql(userId).as("liked_by_me"),
  favoritedByMe: favoritedByMeSql(userId).as("favorited_by_me"),
});

/** A card plus the caller's unfinished cook session on it. */
export type CookSessionRow = CardRow & {
  startedAt: Date;
  progressUpdatedAt: Date;
  stepsViewed: number;
  totalSteps: number;
  /** null once every step has been viewed (confirmation is all that is left). */
  resumeStepNumber: number | null;
};

const totalStepsSql = sql<number>`(select count(*) from ${cookingStep} cs where cs.recipe_id = ${recipe.recipeId})`.mapWith(Number);

/** The step to resume at: the (steps_viewed + 1)-th by step_number, since
 *  progress counts ordinal positions and step numbers may have gaps. */
const resumeStepNumberSql = sql<number | null>`(
  select cs.step_number from ${cookingStep} cs
  where cs.recipe_id = ${recipe.recipeId}
  order by cs.step_number asc
  offset ${recipeCookProgress.stepsViewed} limit 1
)`;

const inProgressWhere = (userId: number) =>
  and(
    eq(recipeCookProgress.userId, userId),
    isNull(recipeCookProgress.completedAt),
    or(eq(recipe.status, "published"), eq(recipe.userId, userId)),
  );

/** Every paginated ordering ends with recipe_id so it is total: without a unique
 *  last key, rows with an equal leading key can repeat or vanish across pages. */
const STABLE_TIE_BREAK = desc(recipe.recipeId);

export const SORT_ORDER: Record<RecipeSort, SQL[]> = {
  newest: [desc(recipe.publishedAt), STABLE_TIE_BREAK],
  most_liked: [desc(likeCountSql), desc(recipe.publishedAt), STABLE_TIE_BREAK],
  most_favorited: [desc(favoriteCountSql), desc(recipe.publishedAt), STABLE_TIE_BREAK],
};

// ===== recommended feed (ADR-013) =====

/** A card plus its score breakdown. The breakdown never leaves the server (the
 *  API shape is unchanged) — it exists so `bun run smoke` can show why a recipe
 *  ranked where it did. */
export type ScoredCardRow = CardRow & {
  score: number;
  affinity: number;
  freshness: number;
  engagement: number;
};

/** `(values (id,w), ...) as p(id,w)` — the profile is at most a few dozen rows
 *  (77 ingredients exist in total), so inlining it beats a temp table. */
const weightedValues = (items: WeightedId[]): SQL =>
  sql`(values ${sql.join(
    items.map((i) => sql`(${i.id}::bigint, ${i.weight}::double precision)`),
    sql`, `,
  )}) as p(id, w)`;

/** Share of the profile's weight in one dimension that this candidate matches,
 *  in 0..1. An empty dimension contributes 0 rather than dividing by zero. */
const dimensionSim = (items: WeightedId[], total: number, join: (values: SQL) => SQL): SQL =>
  items.length === 0 || total <= 0
    ? sql`0::double precision`
    : sql`(coalesce((${join(weightedValues(items))}), 0) / ${total}::double precision)`;

const affinitySql = (p: AffinityProfile): SQL => {
  const ingredientSim = dimensionSim(
    p.ingredients,
    p.ingredientTotal,
    (values) => sql`select sum(p.w) from ${values}
      join ${recipeIngredient} ri
        on ri.recipe_id = ${recipe.recipeId} and ri.ingredient_id = p.id`,
  );
  const cookingMethodSim = dimensionSim(
    p.cookingMethods,
    p.cookingMethodTotal,
    (values) => sql`select sum(p.w) from ${values}
      join ${recipeCookingMethod} rcm
        on rcm.recipe_id = ${recipe.recipeId} and rcm.cooking_method_id = p.id`,
  );
  const categorySim = dimensionSim(
    p.categories,
    p.categoryTotal,
    (values) => sql`select sum(p.w) from ${values} where p.id = ${recipe.categoryId}`,
  );
  return sql`(${DIMENSION_WEIGHT.ingredient} * ${ingredientSim}
    + ${DIMENSION_WEIGHT.cookingMethod} * ${cookingMethodSim}
    + ${DIMENSION_WEIGHT.category} * ${categorySim})`;
};

/** published_at is nullable (app-enforced, not a DB constraint) and a NULL here
 *  would make the whole weighted sum NULL — which sorts FIRST in a DESC order.
 *  created_at is the fallback. */
const ageDaysSql = sql`(extract(epoch from (now() - coalesce(${recipe.publishedAt}, ${recipe.createdAt}))) / 86400.0)`;
const freshnessSql = sql`(1.0 / (1.0 + ${ageDaysSql} / ${FRESHNESS_SCALE_DAYS}::double precision))`;
/** likes/(likes+K): bounded, and independent of which page is being served. */
const engagementSql = sql`(select c::double precision / (c + ${ENGAGEMENT_K}::double precision)
  from (select count(*) as c from ${recipeLike} rl where rl.recipe_id = ${recipe.recipeId}) t)`;

/** Same weights as `composeScore`, over the already-computed component columns of
 *  the inner select — so each component subquery runs once per candidate, not
 *  twice (it would, if the sum repeated the expressions inline). */
const scoreOf = (
  affinity: SQL | SQL.Aliased,
  freshness: SQL | SQL.Aliased,
  engagement: SQL | SQL.Aliased,
): SQL =>
  sql`(${SCORE_WEIGHT.affinity} * ${affinity}
    + ${SCORE_WEIGHT.freshness} * ${freshness}
    + ${SCORE_WEIGHT.engagement} * ${engagement})`;

/** Candidates are every published recipe except the caller's own posts and the
 *  ones they already favorited (those live in the saved list). Affinity only
 *  ranks this set — it never filters it, so a brand-new user still gets a full
 *  page. The count query must use the SAME predicate or total_pages overshoots. */
const recommendableWhere = (userId: number) =>
  and(
    eq(recipe.status, "published"),
    sql`${recipe.userId} <> ${userId}`,
    sql`not exists(select 1 from recipe_favorite rf where rf.recipe_id = ${recipe.recipeId} and rf.user_id = ${userId})`,
  );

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

  // ===== recommended feed (ADR-013) =====

  /**
   * The caller's interest seeds with their master ids, newest first and capped
   * per source. Weighting/dedupe/IDF is NOT done here — `buildAffinityProfile`
   * owns that so it stays unit-testable.
   */
  async loadAffinitySeeds(
    userId: number,
    caps: Record<AffinitySource, number>,
    executor: Executor = db,
  ): Promise<AffinitySeedRow[]> {
    const statuses = sql.join(
      OWN_SIGNAL_STATUSES.map((s) => sql`${s}`),
      sql`, `,
    );
    const rows = (await executor.execute(sql`
      with own as (
        select recipe_id, 'own' as source
        from recipe
        where user_id = ${userId} and status in (${statuses})
        order by coalesce(published_at, created_at) desc, recipe_id desc
        limit ${caps.own}
      ),
      fav as (
        select recipe_id, 'favorite' as source
        from recipe_favorite
        where user_id = ${userId}
        order by created_at desc, recipe_id desc
        limit ${caps.favorite}
      ),
      lik as (
        select recipe_id, 'like' as source
        from recipe_like
        where user_id = ${userId}
        order by created_at desc, recipe_id desc
        limit ${caps.like}
      ),
      seed as (
        select * from own union all select * from fav union all select * from lik
      )
      select
        seed.recipe_id,
        seed.source,
        r.category_id,
        coalesce((select array_agg(ri.ingredient_id) from recipe_ingredient ri
                  where ri.recipe_id = seed.recipe_id), '{}'::bigint[]) as ingredient_ids,
        coalesce((select array_agg(rcm.cooking_method_id) from recipe_cooking_method rcm
                  where rcm.recipe_id = seed.recipe_id), '{}'::bigint[]) as cooking_method_ids
      from seed
      join recipe r on r.recipe_id = seed.recipe_id
    `)) as unknown as Record<string, unknown>[];

    // int8 comes back as a string from postgres.js (no custom type parser)
    const ids = (value: unknown): number[] =>
      Array.isArray(value) ? value.map(Number) : [];
    return rows.map((row) => ({
      recipeId: Number(row.recipe_id),
      source: row.source as AffinitySource,
      ingredientIds: ids(row.ingredient_ids),
      cookingMethodIds: ids(row.cooking_method_ids),
      categoryId: row.category_id == null ? null : Number(row.category_id),
    }));
  }

  /** Published-recipe count per profile ingredient (+ the corpus size) for the
   *  IDF term. Only the profile's ingredients are counted — the rest of the 77
   *  masters would cost the same scan for a number nobody reads. */
  async ingredientFrequency(
    ingredientIds: number[],
    executor: Executor = db,
  ): Promise<IngredientFrequency> {
    const publishedCount = await this.countPublished(executor);
    if (ingredientIds.length === 0) {
      return { publishedCount, documentFrequency: new Map() };
    }
    const rows = await executor
      .select({
        ingredientId: recipeIngredient.ingredientId,
        df: sql<number>`count(distinct ${recipeIngredient.recipeId})`.mapWith(Number),
      })
      .from(recipeIngredient)
      .innerJoin(recipe, eq(recipeIngredient.recipeId, recipe.recipeId))
      .where(
        and(
          eq(recipe.status, "published"),
          inArray(recipeIngredient.ingredientId, ingredientIds),
        ),
      )
      .groupBy(recipeIngredient.ingredientId);
    return {
      publishedCount,
      documentFrequency: new Map(rows.map((r) => [r.ingredientId, r.df])),
    };
  }

  /** One page of the recommended feed. The score is composed in SQL so ORDER BY
   *  + LIMIT/OFFSET stay in the database and pagination is consistent. */
  async listRecommendedCards(
    profile: AffinityProfile,
    opts: { limit: number; offset: number },
    currentUserId: number,
    executor: Executor = db,
  ): Promise<ScoredCardRow[]> {
    // components in an inner select, the weighted sum over its columns outside:
    // the ordering needs the sum, and this way the dimension subqueries and the
    // like count are evaluated once per candidate instead of twice
    const scored = executor
      .select({
        ...cardSelect(currentUserId),
        createdAt: recipe.createdAt, // published_at fallback for the tie-break
        affinity: sql<number>`${affinitySql(profile)}`.mapWith(Number).as("affinity"),
        freshness: sql<number>`${freshnessSql}`.mapWith(Number).as("freshness"),
        engagement: sql<number>`${engagementSql}`.mapWith(Number).as("engagement"),
      })
      .from(recipe)
      .innerJoin(users, eq(recipe.userId, users.userId))
      .leftJoin(masterTier, eq(users.tierId, masterTier.tierId))
      .where(recommendableWhere(currentUserId))
      .as("scored");

    const rows = await executor
      .select()
      .from(scored)
      .orderBy(
        sql`${scoreOf(scored.affinity, scored.freshness, scored.engagement)} desc`,
        sql`coalesce(${scored.publishedAt}, ${scored.createdAt}) desc`,
        desc(scored.recipeId),
      )
      .limit(opts.limit)
      .offset(opts.offset);

    return rows.map(({ createdAt: _createdAt, ...row }) => ({
      ...row,
      score: composeScore(row),
    }));
  }

  async countRecommendable(currentUserId: number, executor: Executor = db): Promise<number> {
    const [row] = await executor
      .select({ total: sql<number>`count(*)`.mapWith(Number) })
      .from(recipe)
      .where(recommendableWhere(currentUserId));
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
      .orderBy(desc(recipeFavorite.createdAt), STABLE_TIE_BREAK)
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

  /** Unfinished cook sessions: a progress row exists but was never confirmed.
   *  A row only exists once a step was marked, so steps_viewed is always >= 1.
   *  Same visibility rule as the saved list (ADR-005) — a recipe pulled back to
   *  private after you started it drops out rather than resuming into a 403. */
  async listInProgressCookCards(
    userId: number,
    opts: { limit: number; offset: number },
    executor: Executor = db,
  ): Promise<CookSessionRow[]> {
    return executor
      .select({
        ...cardSelect(userId),
        startedAt: recipeCookProgress.startedAt,
        progressUpdatedAt: recipeCookProgress.updatedAt,
        stepsViewed: recipeCookProgress.stepsViewed,
        totalSteps: totalStepsSql.as("total_steps"),
        resumeStepNumber: resumeStepNumberSql.as("resume_step_number"),
      })
      .from(recipeCookProgress)
      .innerJoin(recipe, eq(recipeCookProgress.recipeId, recipe.recipeId))
      .innerJoin(users, eq(recipe.userId, users.userId))
      .leftJoin(masterTier, eq(users.tierId, masterTier.tierId))
      .where(inProgressWhere(userId))
      .orderBy(desc(recipeCookProgress.updatedAt), STABLE_TIE_BREAK)
      .limit(opts.limit)
      .offset(opts.offset);
  }

  async countInProgressCook(userId: number, executor: Executor = db): Promise<number> {
    const [row] = await executor
      .select({ total: sql<number>`count(*)`.mapWith(Number) })
      .from(recipeCookProgress)
      .innerJoin(recipe, eq(recipeCookProgress.recipeId, recipe.recipeId))
      .where(inProgressWhere(userId));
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
      .orderBy(
        orderBy === "updated" ? desc(recipe.updatedAt) : desc(recipe.publishedAt),
        STABLE_TIE_BREAK,
      )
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

  // ===== cook mode (ADR-014) =====

  /**
   * Step numbers in display order with their ordinal position. `steps_viewed`
   * counts ordinals, not step_number: cooking_step only guarantees uniqueness,
   * so a recipe numbered 1,2,5 must still be completable.
   */
  async listStepOrdinals(
    recipeId: number,
    executor: Executor = db,
  ): Promise<{ stepNumber: number; ordinal: number }[]> {
    const rows = await executor
      .select({
        stepNumber: cookingStep.stepNumber,
        ordinal: sql<number>`row_number() over (order by ${cookingStep.stepNumber} asc)`.mapWith(Number),
      })
      .from(cookingStep)
      .where(eq(cookingStep.recipeId, recipeId))
      .orderBy(asc(cookingStep.stepNumber));
    return rows;
  }

  async findCookProgress(
    recipeId: number,
    userId: number,
    executor: Executor = db,
  ): Promise<CookProgressRow | null> {
    const [row] = await executor
      .select()
      .from(recipeCookProgress)
      .where(
        and(
          eq(recipeCookProgress.recipeId, recipeId),
          eq(recipeCookProgress.userId, userId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /** Upsert the high-water mark. `greatest` keeps re-reading an earlier step from
   *  moving progress backwards, which makes the call idempotent. */
  async upsertStepsViewed(
    recipeId: number,
    userId: number,
    stepsViewed: number,
    executor: Executor = db,
  ): Promise<CookProgressRow> {
    const [row] = await executor
      .insert(recipeCookProgress)
      .values({ recipeId, userId, stepsViewed })
      .onConflictDoUpdate({
        target: [recipeCookProgress.recipeId, recipeCookProgress.userId],
        set: {
          stepsViewed: sql`greatest(${recipeCookProgress.stepsViewed}, ${stepsViewed})`,
        },
      })
      .returning();
    if (!row) throw new Error("upsertStepsViewed returned no row");
    return row;
  }

  /** Stamp completion. The DB trigger awards the points to both sides — nothing
   *  in the app writes tier_points (ADR-012). */
  async markCookCompleted(
    recipeId: number,
    userId: number,
    executor: Executor = db,
  ): Promise<CookProgressRow> {
    const [row] = await executor
      .update(recipeCookProgress)
      .set({ completedAt: new Date() })
      .where(
        and(
          eq(recipeCookProgress.recipeId, recipeId),
          eq(recipeCookProgress.userId, userId),
        ),
      )
      .returning();
    if (!row) throw new Error("markCookCompleted found no progress row");
    return row;
  }

  /** Tier as the trigger left it, for the completion response. */
  async findUserTier(
    userId: number,
    executor: Executor = db,
  ): Promise<{ tierPoints: number; tierName: string | null } | null> {
    const [row] = await executor
      .select({ tierPoints: users.tierPoints, tierName: masterTier.name })
      .from(users)
      .leftJoin(masterTier, eq(users.tierId, masterTier.tierId))
      .where(eq(users.userId, userId))
      .limit(1);
    return row ?? null;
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
