-- 008 — optional per-step cooking time (2026-07-29).
-- Each cooking step can carry its own duration in minutes. Nullable: the field
-- is optional and never gates publish (recipe.cook_time_minutes stays the
-- user-entered whole-recipe time per ADR-011 — no auto-sum, no coupling).
--
-- Additive and non-destructive. Rollback:
--   alter table cooking_step drop column duration_minutes;

alter table cooking_step
  add column if not exists duration_minutes integer;

comment on column cooking_step.duration_minutes is
  'Optional time for this step, in minutes. Independent of recipe.cook_time_minutes.';
