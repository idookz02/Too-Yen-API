import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  index,
  pgTable,
  smallint,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { quote } from "./quote";
import { recipe } from "./recipe";
import { users } from "./users";

// ===== Daily recipe roll (ADR-016) =====
// One row per roll, never a counter: the log answers "what did I roll today"
// and "do not repeat within the day" for free, and ADR-008's rule (derive, do
// not denormalize) applies to the used-count exactly as it does to like counts.
//
// The 5-per-day cap is a DB invariant, not an app promise: `roll_seq` is
// constrained to 1..5 and unique per (user, day), so two concurrent requests
// that both compute the same seq cannot both land — the loser gets 23505 and
// retries against a fresh count.

export const DAILY_ROLL_LIMIT = 5;

export const dailyRoll = pgTable(
  "daily_roll",
  {
    rollId: bigint("roll_id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    userId: bigint("user_id", { mode: "number" })
      .notNull()
      .references(() => users.userId, { onDelete: "cascade" }),
    /** Calendar day in Asia/Bangkok, computed server-side (see app-date.ts).
     *  `mode: "string"` keeps it date-only — a JS Date would re-introduce the
     *  UTC ambiguity the timezone decision removed. */
    rollDate: date("roll_date", { mode: "string" }).notNull(),
    /** 1..5 within the day — the slot, not just a counter. */
    rollSeq: smallint("roll_seq").notNull(),
    /** set null, not cascade: recipes are hard-deleted, and cascading here
     *  would silently refund a spent roll. The entry stays, recipe-less. */
    recipeId: bigint("recipe_id", { mode: "number" }).references(() => recipe.recipeId, {
      onDelete: "set null",
    }),
    /** null when no active quote existed at roll time — the quote is garnish,
     *  its absence must not fail the roll. */
    quoteId: bigint("quote_id", { mode: "number" }).references(() => quote.quoteId, {
      onDelete: "restrict",
    }),
    rolledAt: timestamp("rolled_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("daily_roll_seq_check", sql`${t.rollSeq} between 1 and ${sql.raw(String(DAILY_ROLL_LIMIT))}`),
    unique("daily_roll_user_date_seq_key").on(t.userId, t.rollDate, t.rollSeq),
    index("idx_daily_roll_user_date").on(t.userId, t.rollDate),
    index("idx_daily_roll_recipe").on(t.recipeId), // `set null` must find these rows
    index("idx_daily_roll_quote").on(t.quoteId), // `restrict` must prove none reference the quote
  ],
);
