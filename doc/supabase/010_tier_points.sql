-- 010 — tier from points, not raw likes (2026-07-30; amends ADR-012).
--
-- Old rule: tier = highest master_tier whose min_likes <= total likes received.
-- New rule: tier = highest master_tier whose min_points <= total POINTS, where
--
--   points = 50 x published recipes
--          + 10 x likes received from other users
--          + 10 x favorites received from other users
--
-- Still state-based: every term is a live COUNT over the current rows, so
-- unpublishing or deleting a recipe lowers the score, and recalc is a pure
-- function of the database — `select recalc_user_tier(user_id) from users`
-- always reproduces the truth. Self-likes and self-favorites are excluded (the
-- owner can engage with their own published recipe; that must not earn points).
--
-- Likes/favorites count on the user's recipes in ANY status, as before: a
-- recipe that was published, collected likes, and was later made private keeps
-- the reputation it earned. Only the 50-point publish term is status-gated.
--
-- Denormalized `users.tier_points` is written by the same function that picks
-- the tier, so GET /profile can show the score without recomputing it.
--
-- Statement order matters: rename first, then the function, then the triggers,
-- and only then the new thresholds + the full recalc (last statement).
--
-- Rollback: rename min_points back, restore the function body from
-- 003_user_tier.sql, drop the three new triggers, restore thresholds
-- (0/51/101/251), drop users.tier_points, then recalc everyone.

-- ===== 1. rename the threshold column =====

alter table public.master_tier rename column min_likes to min_points;
alter table public.master_tier rename constraint master_tier_min_likes_key to master_tier_min_points_key;

comment on column public.master_tier.min_points is
  'Minimum tier points (50/published recipe + 10/like + 10/favorite, self excluded).';

alter table public.users
  add column if not exists tier_points integer not null default 0;

comment on column public.users.tier_points is
  'Denormalized tier score, maintained by recalc_user_tier() (ADR-012 amendment).';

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

-- recipe_like (insert/delete) and users (insert) already fire; recipe (delete)
-- too, and it is what covers likes/favorites cascading away with the recipe.

create or replace function public.trg_favorite_tier()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_owner bigint;
begin
  -- null when the parent recipe is already gone (cascade delete) — recipe_delete_tier
  -- handles that case via old.user_id
  select r.user_id into v_owner
  from recipe r
  where r.recipe_id = coalesce(new.recipe_id, old.recipe_id);
  if v_owner is not null then
    perform recalc_user_tier(v_owner);
  end if;
  return null;
end $$;

drop trigger if exists recipe_favorite_tier on public.recipe_favorite;
create trigger recipe_favorite_tier
after insert or delete on public.recipe_favorite
for each row execute function public.trg_favorite_tier();

-- the API always creates a recipe as draft (0 points), but a seed or import can
-- insert one already published
create or replace function public.trg_recipe_insert_tier()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform recalc_user_tier(new.user_id);
  return null;
end $$;

drop trigger if exists recipe_insert_tier on public.recipe;
create trigger recipe_insert_tier
after insert on public.recipe
for each row execute function public.trg_recipe_insert_tier();

-- publish / unpublish is the only recipe update that moves the score
create or replace function public.trg_recipe_status_tier()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform recalc_user_tier(new.user_id);
  return null;
end $$;

drop trigger if exists recipe_status_tier on public.recipe;
create trigger recipe_status_tier
after update on public.recipe
for each row
when (old.status is distinct from new.status)
execute function public.trg_recipe_status_tier();

-- ===== 4. rescale the thresholds =====

-- The old numbers were likes; under the new units one published recipe (50)
-- would nearly reach the old Commis Chef floor of 51. New floors, roughly:
-- Commis ~ 10 recipes, Sous ~ 10 recipes + 100 engagements, Master ~ 20 + 300.
-- Every new value clears the old maximum (251), so one statement cannot trip
-- the unique index.
update public.master_tier
set min_points = case name
  when 'Rookie'      then 0
  when 'Commis Chef' then 500
  when 'Sous Chef'   then 1500
  when 'Master Chef' then 4000
  else min_points
end
where name in ('Rookie', 'Commis Chef', 'Sous Chef', 'Master Chef');

-- ===== 5. recalc everyone (must stay last) =====

select public.recalc_user_tier(user_id) from public.users;
