/**
 * Cook-mode scoring constant (ADR-014).
 *
 * Confirming a completed dish awards 30 tier points to the recipe's author AND
 * 30 to the cook. **The database is the source of truth**: `recalc_user_tier()`
 * counts completed `recipe_cook_progress` rows and multiplies by 30 (see
 * doc/supabase/011_cook_progress.sql), and no application code writes
 * `tier_points`. This constant exists only so the API can tell the client how
 * many points the call just earned — the same "declared once, appears in SQL and
 * TS" note recorded for `composeScore` in ADR-013. Changing the award means
 * changing both, in one migration.
 */
export const COOK_COMPLETION_POINTS = 30;
