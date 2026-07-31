import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db, type Executor } from "../../../db";
import {
  DAILY_ROLL_LIMIT,
  dailyRoll,
  masterTier,
  quote,
  recipe,
  users,
} from "../../../db/schema";
import { cardSelect, type CardRow } from "../../recipes/repositories/recipes.repository";

export { DAILY_ROLL_LIMIT };

/** One logged roll. recipe_id/quote_id are nullable by design (ADR-016). */
export type RollRow = {
  rollId: number;
  rollSeq: number;
  recipeId: number | null;
  quoteId: number | null;
  rolledAt: Date;
};

export type QuoteRow = { quoteId: number; text: string; author: string | null };

export type InsertRollInput = {
  userId: number;
  rollDate: string;
  rollSeq: number;
  recipeId: number;
  quoteId: number | null;
};

/** Postgres unique_violation. Two requests computing the same roll_seq is the
 *  only way this fires here, and it means "retry", not "over the limit". */
const UNIQUE_VIOLATION = "23505";
const SEQ_CONSTRAINT = "daily_roll_user_date_seq_key";

/**
 * Drizzle wraps driver errors: what reaches the caller is a DrizzleQueryError
 * whose `.cause` is the postgres.js PostgresError carrying `code` and
 * `constraint_name`. Verified against the real driver — checking only the top
 * level silently reports false, which would turn a retryable race into a 500.
 */
export function isRollSeqConflict(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && depth < 4; depth++) {
    const o = e as { code?: string; constraint_name?: string; cause?: unknown };
    if (o.code === UNIQUE_VIOLATION) {
      // constraint_name is absent on some wrappers; a 23505 on this insert can
      // only have come from that one unique index anyway.
      return o.constraint_name === undefined || o.constraint_name === SEQ_CONSTRAINT;
    }
    e = o.cause;
  }
  return false;
}

export class RollRepository {
  /** Run the read-count-then-insert sequence atomically (repo methods take the tx). */
  async transaction<T>(fn: (tx: Executor) => Promise<T>): Promise<T> {
    return db.transaction((tx) => fn(tx));
  }

  /** Today's rolls, oldest slot first — the used-count AND the no-repeat
   *  exclusion list in one query (ADR-008: derive, do not denormalize). */
  async findTodayRolls(
    userId: number,
    rollDate: string,
    executor: Executor = db,
  ): Promise<RollRow[]> {
    return executor
      .select({
        rollId: dailyRoll.rollId,
        rollSeq: dailyRoll.rollSeq,
        recipeId: dailyRoll.recipeId,
        quoteId: dailyRoll.quoteId,
        rolledAt: dailyRoll.rolledAt,
      })
      .from(dailyRoll)
      .where(and(eq(dailyRoll.userId, userId), eq(dailyRoll.rollDate, rollDate)))
      .orderBy(dailyRoll.rollSeq);
  }

  /**
   * One random published recipe id, optionally skipping ids already rolled today.
   * `order by random()` scans the published set — fine at this size; revisit if
   * published recipes ever pass ~100k rows.
   */
  async pickRandomPublishedRecipeId(
    excludeIds: number[] = [],
    executor: Executor = db,
  ): Promise<number | null> {
    const where =
      excludeIds.length > 0
        ? and(eq(recipe.status, "published"), notInArray(recipe.recipeId, excludeIds))
        : eq(recipe.status, "published");
    const [row] = await executor
      .select({ recipeId: recipe.recipeId })
      .from(recipe)
      .where(where)
      .orderBy(sql`random()`)
      .limit(1);
    return row?.recipeId ?? null;
  }

  /** One random active quote, or null when none are active. */
  async pickRandomQuote(executor: Executor = db): Promise<QuoteRow | null> {
    const [row] = await executor
      .select({ quoteId: quote.quoteId, text: quote.text, author: quote.author })
      .from(quote)
      .where(eq(quote.isActive, true))
      .orderBy(sql`random()`)
      .limit(1);
    return row ?? null;
  }

  /** Throws a 23505 (see isRollSeqConflict) when the slot was taken concurrently. */
  async insertRoll(input: InsertRollInput, executor: Executor = db): Promise<RollRow> {
    const [row] = await executor
      .insert(dailyRoll)
      .values({
        userId: input.userId,
        rollDate: input.rollDate,
        rollSeq: input.rollSeq,
        recipeId: input.recipeId,
        quoteId: input.quoteId,
      })
      .returning({
        rollId: dailyRoll.rollId,
        rollSeq: dailyRoll.rollSeq,
        recipeId: dailyRoll.recipeId,
        quoteId: dailyRoll.quoteId,
        rolledAt: dailyRoll.rolledAt,
      });
    return row!;
  }

  /** Cards for already-rolled recipes — deliberately NOT filtered by status:
   *  a recipe unpublished after the roll was still validly shown, and dropping
   *  it here would make the history shorter than the spent slots. */
  async findCardsByIds(
    recipeIds: number[],
    currentUserId: number,
    executor: Executor = db,
  ): Promise<CardRow[]> {
    if (recipeIds.length === 0) return [];
    return executor
      .select(cardSelect(currentUserId))
      .from(recipe)
      .innerJoin(users, eq(recipe.userId, users.userId))
      .leftJoin(masterTier, eq(users.tierId, masterTier.tierId))
      .where(inArray(recipe.recipeId, recipeIds));
  }

  /** Quotes by id — likewise unfiltered by is_active, for the same reason. */
  async findQuotesByIds(
    quoteIds: number[],
    executor: Executor = db,
  ): Promise<QuoteRow[]> {
    if (quoteIds.length === 0) return [];
    return executor
      .select({ quoteId: quote.quoteId, text: quote.text, author: quote.author })
      .from(quote)
      .where(inArray(quote.quoteId, quoteIds));
  }
}

export const rollRepository = new RollRepository();
