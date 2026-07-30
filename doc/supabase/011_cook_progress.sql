-- 011 — step-by-step cook mode + completion points (2026-07-30; ADR-014,
-- amends ADR-012's scoring function again).
--
-- A user walks a recipe one step at a time and confirms when the dish is done.
-- Confirming awards 30 points to the recipe's author AND 30 to the cook:
--
--   points = 50 x published recipes
--          + 10 x likes received from other users
--          + 10 x favorites received from other users
--          + 30 x completions of my recipes, by other users     (new)
--          + 30 x completions I made, of other users' recipes   (new)
--
-- Still state-based: both new terms are live COUNTs over recipe_cook_progress,
-- so deleting a progress row lowers both sides' scores and
-- `select recalc_user_tier(user_id) from users` still reproduces the truth.
-- Self-completions earn nothing on either side, mirroring the existing
-- self-like/self-favorite exclusion (the author can cook their own recipe).
--
-- One row per (user, recipe): PK makes the 30 points a once-per-pair award, so
-- re-cooking the same recipe cannot farm points. `steps_viewed` counts steps in
-- ORDINAL order (1st, 2nd, … by step_number asc), NOT raw step_number:
-- cooking_step only guarantees uniqueness, not a contiguous 1..N, and a recipe
-- numbered 1,2,5 would otherwise be impossible to complete forever.
--
-- Tier thresholds are NOT rescaled: completing a recipe takes real effort and
-- is expected to be far rarer than a like or a favorite.
--
-- Rollback: drop the two triggers + trg_cook_progress_tier(), restore the
-- recalc_user_tier() body from 010_tier_points.sql, drop the table, then
-- `select recalc_user_tier(user_id) from users`.

-- ===== 1. the table =====

create table if not exists public.recipe_cook_progress (
  user_id bigint not null references public.users(user_id) on delete cascade,
  recipe_id bigint not null references public.recipe(recipe_id) on delete cascade,
  -- how many steps have been viewed in order; ordinal position, not step_number
  steps_viewed integer not null default 0,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key (recipe_id, user_id)
);

alter table public.recipe_cook_progress enable row level security;

comment on table public.recipe_cook_progress is
  'Step-by-step cook progress + completion, one row per (recipe, user) (ADR-014).';
comment on column public.recipe_cook_progress.steps_viewed is
  'Steps viewed in ordinal order (by step_number asc) — gap-proof high-water mark.';
comment on column public.recipe_cook_progress.completed_at is
  'Set once the cook confirms; awards 30 points to the author and 30 to the cook.';

-- the scoring function counts completions per recipe; partial index keeps that
-- to the rows that can actually contribute
create index if not exists idx_cook_progress_completed
  on public.recipe_cook_progress (recipe_id)
  where completed_at is not null;

-- "completions I made" — the cook-side term of the score
create index if not exists idx_cook_progress_user_completed
  on public.recipe_cook_progress (user_id)
  where completed_at is not null;

-- reuse the shared updated_at trigger function + its naming (004_updated_at.sql)
drop trigger if exists trg_recipe_cook_progress_updated_at on public.recipe_cook_progress;
create trigger trg_recipe_cook_progress_updated_at
before update on public.recipe_cook_progress
for each row execute function public.set_updated_at();

-- ===== 2. the scoring function =====

create or replace function public.recalc_user_tier(p_user_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare v_points integer;
begin
  -- one expression, one variable: tier_id and tier_points can never disagree
  select
      50 * (select count(*)
            from recipe r
            where r.user_id = p_user_id and r.status = 'published')
    + 10 * (select count(*)
            from recipe_like rl
            join recipe r on r.recipe_id = rl.recipe_id
            where r.user_id = p_user_id and rl.user_id <> r.user_id)
    + 10 * (select count(*)
            from recipe_favorite rf
            join recipe r on r.recipe_id = rf.recipe_id
            where r.user_id = p_user_id and rf.user_id <> r.user_id)
    -- someone else cooked my recipe to the end
    + 30 * (select count(*)
            from recipe_cook_progress cp
            join recipe r on r.recipe_id = cp.recipe_id
            where r.user_id = p_user_id
              and cp.completed_at is not null
              and cp.user_id <> r.user_id)
    -- I cooked someone else's recipe to the end
    + 30 * (select count(*)
            from recipe_cook_progress cp
            join recipe r on r.recipe_id = cp.recipe_id
            where cp.user_id = p_user_id
              and cp.completed_at is not null
              and cp.user_id <> r.user_id)
  into v_points;

  update users u
  set tier_points = v_points,
      tier_id = (
        select t.tier_id
        from master_tier t
        where t.is_active and t.min_points <= v_points
        order by t.min_points desc
        limit 1
      )
  where u.user_id = p_user_id;
end $$;

-- ===== 3. triggers =====

-- Both sides of a completion must be recalculated, and the cook side is the one
-- 010 got wrong for favorites: on a cascade delete the parent recipe is already
-- gone, so the owner cannot be looked up — but old.user_id (the cook) is always
-- there. Recalc the cook unconditionally, the owner only when still resolvable.
create or replace function public.trg_cook_progress_tier()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_cook bigint := coalesce(new.user_id, old.user_id);
  v_owner bigint;
begin
  select r.user_id into v_owner
  from recipe r
  where r.recipe_id = coalesce(new.recipe_id, old.recipe_id);

  perform recalc_user_tier(v_cook);
  if v_owner is not null and v_owner <> v_cook then
    perform recalc_user_tier(v_owner);
  end if;
  return null;
end $$;

-- marking a step viewed moves no points, so only completion changes fire
drop trigger if exists cook_progress_insert_tier on public.recipe_cook_progress;
create trigger cook_progress_insert_tier
after insert on public.recipe_cook_progress
for each row
when (new.completed_at is not null)
execute function public.trg_cook_progress_tier();

drop trigger if exists cook_progress_complete_tier on public.recipe_cook_progress;
create trigger cook_progress_complete_tier
after update on public.recipe_cook_progress
for each row
when (old.completed_at is distinct from new.completed_at)
execute function public.trg_cook_progress_tier();

-- a completed row disappearing (row deleted, user deleted, recipe deleted via
-- cascade) must take its 30+30 with it
drop trigger if exists cook_progress_delete_tier on public.recipe_cook_progress;
create trigger cook_progress_delete_tier
after delete on public.recipe_cook_progress
for each row
when (old.completed_at is not null)
execute function public.trg_cook_progress_tier();

-- ===== 4. recalc everyone (must stay last) =====

select public.recalc_user_tier(user_id) from public.users;
