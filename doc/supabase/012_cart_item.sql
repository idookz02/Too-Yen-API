-- 012 — shopping cart of missing ingredients, per user per recipe
-- (2026-07-30; ADR-015). 19th table.
--
-- The search screen lets a user pick the ingredients they have; a recipe they
-- find then needs some they do not. cart_item is where those go, kept grouped
-- by the recipe they came from ("recipe A is missing 1,2; recipe B is missing
-- 3,4") so the cart screen can show the same grouping the user built.
--
-- One row per (user, recipe, ingredient). The composite PK is the whole design:
--   * adding the same item twice is a no-op, not a duplicate row
--   * "my cart" and "my cart for recipe X" are both prefix scans of the PK,
--     so no extra index is needed for either read path
--   * the same ingredient needed by two recipes is deliberately two rows —
--     the per-recipe view needs them separate, and the summary re-groups them
--
-- No amount/unit column here on purpose: quantities are joined live from
-- recipe_ingredient at read time (ADR-008's derive-don't-denormalize, same as
-- like/favorite counts). Editing a recipe therefore updates every cart holding
-- it, and an ingredient the author later removes leaves a row whose amount
-- reads as null rather than vanishing from someone's shopping list.
--
-- There is no pantry table: what the user "has" is passed in per request, the
-- same contract /search/match already uses.
--
-- Rollback: drop table public.cart_item;

create table if not exists public.cart_item (
  user_id bigint not null references public.users(user_id) on delete cascade,
  recipe_id bigint not null references public.recipe(recipe_id) on delete cascade,
  ingredient_id bigint not null references public.ingredient(ingredient_id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (user_id, recipe_id, ingredient_id)
);

alter table public.cart_item enable row level security;

comment on table public.cart_item is
  'Per-user shopping cart of missing ingredients, grouped by the recipe they came from (ADR-015).';
comment on column public.cart_item.ingredient_id is
  'No amount/unit stored — joined live from recipe_ingredient at read time.';

-- recipe delete cascades through this table; without the index that is a seq scan
create index if not exists idx_cart_item_recipe
  on public.cart_item (recipe_id);

-- on delete restrict has to prove no cart row references the ingredient
create index if not exists idx_cart_item_ingredient
  on public.cart_item (ingredient_id);
