import {
  DAILY_ROLL_LIMIT,
  isRollSeqConflict,
  rollRepository,
  type QuoteRow,
  type RollRepository,
  type RollRow,
} from "../repositories/roll.repository";
import { mapRecipeCard } from "../../recipes/services/recipe-card";
import { storageService, type StorageService } from "../../../shared/services/storage.service";
import { AppError, conflict } from "../../../shared/utils/errors";
import { appToday, nextResetAt } from "../../../shared/utils/app-date";
import type { CurrentUser } from "../../../shared/plugins/auth.plugin";

export type RollServiceDeps = {
  repo?: RollRepository;
  storage?: Pick<StorageService, "publicUrl">;
  /** Injected in tests so "today" and "resets at" are not wall-clock dependent. */
  now?: () => Date;
};

/**
 * How many times a lost race is re-attempted. A conflict means another request
 * took the slot this one computed, so the retry re-reads the count — it is not
 * "over the limit" until a fresh count says so.
 */
const MAX_ATTEMPTS = DAILY_ROLL_LIMIT;

const mapQuote = (q: QuoteRow) => ({
  quote_id: q.quoteId,
  text: q.text,
  author: q.author,
});

export class RollService {
  private readonly repo: RollRepository;
  private readonly storage: Pick<StorageService, "publicUrl">;
  private readonly now: () => Date;

  constructor(deps: RollServiceDeps = {}) {
    this.repo = deps.repo ?? rollRepository;
    this.storage = deps.storage ?? storageService;
    this.now = deps.now ?? (() => new Date());
  }

  // ===== POST /roll =====

  /**
   * Draw one random published recipe plus one random active quote, and spend a
   * slot. Everything happens in one transaction: an empty pool rolls the insert
   * back, so a user is never charged for a draw the system could not make.
   */
  async roll(user: CurrentUser) {
    const rollDate = appToday(this.now());

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        return await this.attemptRoll(user, rollDate);
      } catch (err) {
        // The whole transaction is aborted once the insert raises, so the retry
        // has to restart it — not just the insert.
        if (isRollSeqConflict(err)) continue;
        throw err;
      }
    }
    throw conflict("Could not reserve a roll slot — try again", "ROLL_CONFLICT");
  }

  private async attemptRoll(user: CurrentUser, rollDate: string) {
    const { row, quote } = await this.repo.transaction(async (tx) => {
      const today = await this.repo.findTodayRolls(user.userId, rollDate, tx);
      if (today.length >= DAILY_ROLL_LIMIT) {
        throw new AppError(
          429,
          `Daily limit of ${DAILY_ROLL_LIMIT} rolls reached — you can roll again tomorrow`,
          "DAILY_LIMIT_REACHED",
        );
      }

      // No repeats within the day; if that empties the pool (fewer recipes than
      // rolls), fall back to the full one rather than failing the roll.
      const rolledToday = today
        .map((r) => r.recipeId)
        .filter((id): id is number => id !== null);
      const recipeId =
        (await this.repo.pickRandomPublishedRecipeId(rolledToday, tx)) ??
        (await this.repo.pickRandomPublishedRecipeId([], tx));
      if (recipeId === null) {
        throw new AppError(409, "No published recipes to roll yet", "NO_RECIPES_AVAILABLE");
      }

      const quote = await this.repo.pickRandomQuote(tx);
      const row = await this.repo.insertRoll(
        {
          userId: user.userId,
          rollDate,
          rollSeq: today.length + 1,
          recipeId,
          quoteId: quote?.quoteId ?? null,
        },
        tx,
      );
      return { row, quote };
    });

    // The insert committed, so the recipe existed a moment ago; only a delete
    // landing in that window can miss here, and the card is not nullable on a
    // fresh roll. A 500 there is honest — the slot is already spent.
    const [card] = await this.repo.findCardsByIds([row.recipeId!], user.userId);
    return {
      roll_seq: row.rollSeq,
      rolled_at: row.rolledAt.toISOString(),
      recipe: this.mapCard(card!, user),
      quote: quote ? mapQuote(quote) : null,
      ...this.counters(row.rollSeq),
    };
  }

  // ===== GET /roll/today =====

  /** Today's rolls, replayable after an app restart. Costs no quota. */
  async today(user: CurrentUser) {
    const rollDate = appToday(this.now());
    const rows = await this.repo.findTodayRolls(user.userId, rollDate);

    const cards = await this.repo.findCardsByIds(
      unique(rows.map((r) => r.recipeId)),
      user.userId,
    );
    const quotes = await this.repo.findQuotesByIds(unique(rows.map((r) => r.quoteId)));
    const cardById = new Map(cards.map((c) => [c.recipeId, c]));
    const quoteById = new Map(quotes.map((q) => [q.quoteId, q]));

    return {
      data: rows.map((r) => ({
        roll_seq: r.rollSeq,
        rolled_at: r.rolledAt.toISOString(),
        recipe: this.hydrateCard(r, cardById, user),
        quote: this.hydrateQuote(r, quoteById),
      })),
      ...this.counters(rows.length),
    };
  }

  // ===== GET /roll/quota =====

  /** The counters alone — same numbers as `today`, without hydrating cards. */
  async quota(user: CurrentUser) {
    const rows = await this.repo.findTodayRolls(user.userId, appToday(this.now()));
    return this.counters(rows.length);
  }

  // ===== helpers =====

  private counters(used: number) {
    return {
      limit: DAILY_ROLL_LIMIT,
      used,
      rolls_remaining: Math.max(0, DAILY_ROLL_LIMIT - used),
      resets_at: nextResetAt(this.now()).toISOString(),
    };
  }

  private mapCard(row: Parameters<typeof mapRecipeCard>[0], user: CurrentUser) {
    return mapRecipeCard(row, user.userId, (b, p) => this.storage.publicUrl(b, p));
  }

  /** null when the recipe was deleted after the roll (`on delete set null`). */
  private hydrateCard(
    r: RollRow,
    cardById: Map<number, Parameters<typeof mapRecipeCard>[0]>,
    user: CurrentUser,
  ) {
    if (r.recipeId === null) return null;
    const card = cardById.get(r.recipeId);
    return card ? this.mapCard(card, user) : null;
  }

  private hydrateQuote(r: RollRow, quoteById: Map<number, QuoteRow>) {
    if (r.quoteId === null) return null;
    const q = quoteById.get(r.quoteId);
    return q ? mapQuote(q) : null;
  }
}

const unique = (ids: (number | null)[]): number[] => [
  ...new Set(ids.filter((id): id is number => id !== null)),
];

export const rollService = new RollService();
