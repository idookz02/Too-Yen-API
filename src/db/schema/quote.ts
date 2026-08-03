import { sql } from "drizzle-orm";
import { bigint, boolean, index, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";

// ===== Motivational quote drawn alongside a daily roll (ADR-016) =====
// Its own table rather than a 6th master type: a quote is text + author, not a
// unique 100-char name, and ADR-003's reactivate-on-duplicate-name rule means
// nothing here. Retired with is_active — never hard-deleted, because daily_roll
// rows reference it with `on delete restrict`.

export const quote = pgTable(
  "quote",
  {
    quoteId: bigint("quote_id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    text: varchar("text", { length: 500 }).notNull(),
    author: varchar("author", { length: 100 }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }) // set_updated_at() trigger
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("idx_quote_active").on(t.quoteId).where(sql`is_active`),
  ],
).enableRLS();
