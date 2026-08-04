/**
 * RollService unit tests with an in-memory mock repository (ADR-016).
 * Covers: the 5/day cap, the DB-invariant retry path (23505 → retry, not 429),
 * empty pool → 409 without spending quota, no-repeat within the day plus the
 * fallback when the pool is smaller than the quota, history that is not
 * re-filtered by status/is_active, and the Asia/Bangkok day boundary.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { RollService } from "../src/modules/roll/services/roll.service";
import { AppError } from "../src/shared/utils/errors";
import { appToday, nextResetAt } from "../src/shared/utils/app-date";
import type {
  InsertRollInput,
  QuoteRow,
  RollRepository,
  RollRow,
} from "../src/modules/roll/repositories/roll.repository";
import type { CardRow } from "../src/modules/recipes/repositories/recipes.repository";

const me = { userId: 1, role: "user" };

type Stored = RollRow & { userId: number; rollDate: string };

type State = {
  rolls: Stored[];
  publishedIds: number[];
  /** every recipe that exists, published or not — history hydrates from this */
  allIds: number[];
  quotes: QuoteRow[];
  activeQuoteIds: number[];
  /** ids the next pick should return, in order; falls back to first candidate */
  nextPick: number[];
  /** when set, the next insert raises a unique violation once */
  conflictOnce: boolean;
};

let state: State;
let service: RollService;
let nextRollId: number;

const card = (recipeId: number): CardRow => ({
  recipeId,
  recipeName: `recipe-${recipeId}`,
  status: "published",
  publishedAt: new Date("2026-07-01T00:00:00Z"),
  authorId: 9,
  authorName: "Author",
  authorAvatarPath: null,
  tierName: null,
  coverPath: null,
  likeCount: 0,
  favoriteCount: 0,
  commentCount: 0,
  likedByMe: false,
  favoritedByMe: false,
});

/** Shaped like what drizzle actually throws: the driver error is the `.cause`
 *  of a DrizzleQueryError, not the top-level object (verified against the real
 *  driver — a top-level-only check reports false and 500s a retryable race). */
const uniqueViolation = () =>
  Object.assign(new Error("Failed query"), {
    name: "DrizzleQueryError",
    cause: Object.assign(new Error("duplicate key value violates unique constraint"), {
      name: "PostgresError",
      code: "23505",
      constraint_name: "daily_roll_user_date_seq_key",
    }),
  });

const mockRepo = (): RollRepository =>
  ({
    async transaction<T>(fn: (tx: never) => Promise<T>) {
      // The mock has no real rollback; every write in this suite is the single
      // insert at the end, so an early throw leaves state untouched anyway.
      return fn({} as never);
    },
    async findTodayRolls(userId: number, rollDate: string) {
      return state.rolls
        .filter((r) => r.userId === userId && r.rollDate === rollDate)
        .sort((a, b) => a.rollSeq - b.rollSeq);
    },
    async pickRandomPublishedRecipeId(excludeIds: number[] = []) {
      const pool = state.publishedIds.filter((id) => !excludeIds.includes(id));
      if (pool.length === 0) return null;
      const forced = state.nextPick.find((id) => pool.includes(id));
      if (forced !== undefined) {
        state.nextPick = state.nextPick.filter((id) => id !== forced);
        return forced;
      }
      return pool[0]!;
    },
    async pickRandomQuote() {
      const active = state.quotes.filter((q) => state.activeQuoteIds.includes(q.quoteId));
      return active[0] ?? null;
    },
    async insertRoll(input: InsertRollInput) {
      if (state.conflictOnce) {
        state.conflictOnce = false;
        throw uniqueViolation();
      }
      if (
        state.rolls.some(
          (r) =>
            r.userId === input.userId &&
            r.rollDate === input.rollDate &&
            r.rollSeq === input.rollSeq,
        )
      ) {
        throw uniqueViolation();
      }
      const row: Stored = {
        rollId: nextRollId++,
        userId: input.userId,
        rollDate: input.rollDate,
        rollSeq: input.rollSeq,
        recipeId: input.recipeId,
        quoteId: input.quoteId,
        rolledAt: new Date("2026-07-31T04:20:00.000Z"),
      };
      state.rolls.push(row);
      return row;
    },
    async findCardsByIds(recipeIds: number[]) {
      // deliberately not filtered by status — mirrors the real query
      return recipeIds.filter((id) => state.allIds.includes(id)).map(card);
    },
    async findQuotesByIds(quoteIds: number[]) {
      return state.quotes.filter((q) => quoteIds.includes(q.quoteId));
    },
  }) as unknown as RollRepository;

const build = (now = () => new Date("2026-07-31T04:20:00.000Z")) =>
  new RollService({
    repo: mockRepo(),
    storage: { publicUrl: (b, p) => `https://cdn.test/${b}/${p}` },
    now,
  });

beforeEach(() => {
  nextRollId = 1;
  state = {
    rolls: [],
    publishedIds: [10, 11, 12, 13, 14, 15],
    allIds: [10, 11, 12, 13, 14, 15],
    quotes: [{ quoteId: 1, text: "ลงมือเลย", author: null }],
    activeQuoteIds: [1],
    nextPick: [],
    conflictOnce: false,
  };
  service = build();
});

describe("POST /roll", () => {
  it("returns a card, a quote and the remaining count", async () => {
    const res = await service.roll(me);
    expect(res.roll_seq).toBe(1);
    expect(res.recipe.recipe_id).toBe(10);
    expect(res.quote).toEqual({ quote_id: 1, text: "ลงมือเลย", author: null });
    expect(res.rolls_remaining).toBe(4);
    expect(res.limit).toBe(5);
  });

  it("allows exactly 5 rolls a day, then 429 DAILY_LIMIT_REACHED", async () => {
    for (let i = 0; i < 5; i++) await service.roll(me);
    expect(state.rolls).toHaveLength(5);

    const err = (await service.roll(me).catch((e) => e)) as AppError;
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(429);
    expect(err.code).toBe("DAILY_LIMIT_REACHED");
    expect(state.rolls).toHaveLength(5); // the rejected call spent nothing
  });

  it("retries a lost race instead of reporting the limit", async () => {
    state.conflictOnce = true;
    const res = await service.roll(me);
    expect(res.roll_seq).toBe(1);
    expect(state.rolls).toHaveLength(1);
  });

  it("does not repeat a recipe already rolled today", async () => {
    const first = await service.roll(me);
    const second = await service.roll(me);
    expect(second.recipe.recipe_id).not.toBe(first.recipe.recipe_id);
  });

  it("falls back to the full pool when every recipe was already rolled", async () => {
    state.publishedIds = [10]; // pool smaller than the quota
    const first = await service.roll(me);
    const second = await service.roll(me);
    expect(first.recipe.recipe_id).toBe(10);
    expect(second.recipe.recipe_id).toBe(10);
    expect(second.roll_seq).toBe(2);
  });

  it("409s without spending quota when nothing is published", async () => {
    state.publishedIds = [];
    const err = (await service.roll(me).catch((e) => e)) as AppError;
    expect(err.statusCode).toBe(409);
    expect(err.code).toBe("NO_RECIPES_AVAILABLE");
    expect(state.rolls).toHaveLength(0);
    expect((await service.quota(me)).rolls_remaining).toBe(5);
  });

  it("still rolls when no quote is active", async () => {
    state.activeQuoteIds = [];
    const res = await service.roll(me);
    expect(res.recipe.recipe_id).toBe(10);
    expect(res.quote).toBeNull();
  });

  it("counts a fresh day separately (Asia/Bangkok boundary)", async () => {
    // 16:59Z is 23:59 in Bangkok; 17:00Z is the next local day.
    const before = build(() => new Date("2026-07-31T16:59:00.000Z"));
    const after = build(() => new Date("2026-07-31T17:00:00.000Z"));
    for (let i = 0; i < 5; i++) await before.roll(me);

    expect((await before.quota(me)).rolls_remaining).toBe(0);
    expect((await after.quota(me)).rolls_remaining).toBe(5);
  });
});

describe("GET /roll/today", () => {
  it("replays today's rolls without spending quota", async () => {
    await service.roll(me);
    await service.roll(me);

    const res = await service.today(me);
    expect(res.data).toHaveLength(2);
    expect(res.data.map((d) => d.roll_seq)).toEqual([1, 2]);
    expect(res.used).toBe(2);
    expect(res.rolls_remaining).toBe(3);
    expect(state.rolls).toHaveLength(2);
  });

  it("keeps an entry whose recipe was unpublished after the roll", async () => {
    await service.roll(me);
    state.publishedIds = []; // author unpublished it; the recipe row still exists

    const res = await service.today(me);
    expect(res.data).toHaveLength(1);
    expect(res.data[0]!.recipe?.recipe_id).toBe(10);
  });

  it("keeps an entry whose recipe was deleted, with a null card", async () => {
    await service.roll(me);
    state.allIds = []; // hard-deleted → daily_roll.recipe_id went null
    state.rolls[0]!.recipeId = null;

    const res = await service.today(me);
    expect(res.data).toHaveLength(1);
    expect(res.data[0]!.recipe).toBeNull();
    expect(res.used).toBe(1); // the slot stays spent
  });

  it("keeps a quote that was retired after the roll", async () => {
    await service.roll(me);
    state.activeQuoteIds = [];

    const res = await service.today(me);
    expect(res.data[0]!.quote?.quote_id).toBe(1);
  });
});

describe("GET /roll/quota", () => {
  it("counts down and reports the next Bangkok midnight", async () => {
    const now = new Date("2026-07-31T04:20:00.000Z");
    expect(await service.quota(me)).toMatchObject({ limit: 5, used: 0, rolls_remaining: 5 });

    await service.roll(me);
    const res = await service.quota(me);
    expect(res).toMatchObject({ used: 1, rolls_remaining: 4 });
    expect(res.resets_at).toBe(nextResetAt(now).toISOString());
  });
});

describe("app-date", () => {
  it("rolls the local day over at 17:00Z, not midnight UTC", () => {
    expect(appToday(new Date("2026-07-31T16:59:59.000Z"))).toBe("2026-07-31");
    expect(appToday(new Date("2026-07-31T17:00:00.000Z"))).toBe("2026-08-01");
  });

  it("resets at the next Bangkok midnight", () => {
    expect(nextResetAt(new Date("2026-07-31T04:20:00.000Z")).toISOString()).toBe(
      "2026-07-31T17:00:00.000Z",
    );
    // month boundary: 31 Jul 17:00Z is already 1 Aug locally
    expect(nextResetAt(new Date("2026-07-31T17:00:00.000Z")).toISOString()).toBe(
      "2026-08-01T17:00:00.000Z",
    );
  });
});
