-- 013 — daily recipe roll + the quotes drawn with it
-- (2026-07-31; ADR-016). 21st and 22nd tables.
--
-- "What should I cook today?" draws one random published recipe plus one random
-- quote, five times a day per user, resetting at Asia/Bangkok midnight.
--
-- daily_roll is a LOG, not a counter: one row per roll. The used-count is a
-- COUNT over it (ADR-008's derive-don't-denormalize, same as like counts), and
-- the same rows answer "what did I roll today" and "do not draw the same recipe
-- twice today" without a second table.
--
-- The 5/day cap is a DB invariant, not an app promise. roll_seq is the slot
-- (1..5) rather than a bare counter, so:
--   * check (roll_seq between 1 and 5) makes a 6th row impossible
--   * unique (user_id, roll_date, roll_seq) makes two concurrent requests that
--     both computed the same seq collide — the loser gets 23505 and retries
--     against a fresh count instead of quietly producing roll number 6
--
-- roll_date is a date, computed by the app in Asia/Bangkok. It is not derived
-- from rolled_at in SQL on purpose: a generated column would need the timezone
-- name baked into the DDL, and the app already owns that constant.
--
-- recipe_id is `on delete set null`, NOT cascade: recipes are hard-deleted, and
-- cascading would delete the log row and thereby refund a spent roll — someone
-- else deleting their recipe must not hand this user a 6th draw. The entry
-- stays, recipe-less, exactly like ADR-015's orphaned cart rows.
--
-- quote_id is nullable (no active quote → the roll still happens; the quote is
-- garnish) and `on delete restrict` (quotes retire via is_active, never delete).
--
-- Rollback: drop table public.daily_roll; drop table public.quote;

-- ===== quote =====
-- Its own table rather than a 6th master type (ADR-004's separate-tables rule):
-- a quote is text + author, not a unique 100-char name, and ADR-003's
-- reactivate-on-duplicate-name behaviour is meaningless for it.

create table if not exists public.quote (
  quote_id   bigint generated always as identity primary key,
  text       varchar(500) not null,
  author     varchar(100),
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.quote enable row level security;

comment on table public.quote is
  'Motivational quotes drawn beside a daily roll (ADR-016). Retired via is_active, never deleted.';
comment on column public.quote.author is
  'null when the line is a proverb rather than a quotation.';

-- shared stamper from 004
drop trigger if exists trg_quote_updated_at on public.quote;
create trigger trg_quote_updated_at
  before update on public.quote
  for each row execute function set_updated_at();

-- the draw filters on is_active; partial index keeps it off the retired rows
create index if not exists idx_quote_active
  on public.quote (quote_id) where is_active;

-- ===== daily_roll =====

create table if not exists public.daily_roll (
  roll_id   bigint generated always as identity primary key,
  user_id   bigint not null references public.users(user_id) on delete cascade,
  roll_date date not null,
  roll_seq  smallint not null,
  recipe_id bigint references public.recipe(recipe_id) on delete set null,
  quote_id  bigint references public.quote(quote_id) on delete restrict,
  rolled_at timestamptz not null default now(),
  constraint daily_roll_seq_check check (roll_seq between 1 and 5),
  constraint daily_roll_user_date_seq_key unique (user_id, roll_date, roll_seq)
);

alter table public.daily_roll enable row level security;

comment on table public.daily_roll is
  'One row per roll (ADR-016). Quota used = count of today''s rows; the cap is enforced by roll_seq.';
comment on column public.daily_roll.roll_date is
  'Calendar day in Asia/Bangkok, computed app-side — not derived from rolled_at.';
comment on column public.daily_roll.roll_seq is
  'Slot 1..5 within the day. The unique index on (user_id, roll_date, roll_seq) is what makes the cap racy-safe.';
comment on column public.daily_roll.recipe_id is
  'null when the recipe was hard-deleted after the roll — set null, so the spent slot is not refunded.';

-- serves both the count and the "already rolled today" exclusion
create index if not exists idx_daily_roll_user_date
  on public.daily_roll (user_id, roll_date);

-- recipe delete has to find these rows to null them; without the index, seq scan
create index if not exists idx_daily_roll_recipe
  on public.daily_roll (recipe_id);

-- on delete restrict has to prove no roll references the quote
create index if not exists idx_daily_roll_quote
  on public.daily_roll (quote_id);
