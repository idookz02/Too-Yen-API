import { Elysia } from "elysia";
import { authPlugin } from "../../shared/plugins/auth.plugin";
import { rollService } from "./services/roll.service";
import { QuotaResponseDTO, RollResponseDTO, TodayResponseDTO } from "./dto/roll.dto";

/**
 * Module 8 — Daily roll (doc/api/08-roll.md, ADR-016). Bearer on all routes;
 * the quota is always the caller's own — user_id comes from the JWT.
 */
export const rollController = new Elysia({ prefix: "/roll" })
  .use(authPlugin)

  // ===== 1. roll =====
  .post("/", ({ currentUser }) => rollService.roll(currentUser), {
    response: { 200: RollResponseDTO },
    detail: {
      tags: ["Roll"],
      summary: "Roll a random recipe for today, with a quote",
      description:
        "Spends one of 5 daily slots (resets at Asia/Bangkok midnight). Draws uniformly " +
        "from published recipes, skipping the ones already rolled today unless that " +
        "empties the pool. `200` — not 201: the result is a draw, not a resource to " +
        "fetch later. `429 DAILY_LIMIT_REACHED` when the 5 slots are spent; " +
        "`409 NO_RECIPES_AVAILABLE` when nothing is published, and that case costs no " +
        "quota. The quote comes back `null` if no active quote exists — it never " +
        "blocks the draw.",
    },
  })

  // ===== 2. what did I roll today =====
  .get("/today", ({ currentUser }) => rollService.today(currentUser), {
    response: { 200: TodayResponseDTO },
    detail: {
      tags: ["Roll"],
      summary: "Today's rolls",
      description:
        "Replay of every roll spent today, oldest slot first — costs no quota. Entries " +
        "are not re-filtered by recipe status or quote is_active: what was validly " +
        "shown stays shown. A recipe deleted after the roll comes back as `null`, and " +
        "the spent slot still counts.",
    },
  })

  // ===== 3. how many left =====
  .get("/quota", ({ currentUser }) => rollService.quota(currentUser), {
    response: { 200: QuotaResponseDTO },
    detail: {
      tags: ["Roll"],
      summary: "Rolls left today",
      description:
        "The counters alone, without hydrating recipe cards — the same numbers " +
        "`/roll/today` returns. `resets_at` is the next Asia/Bangkok midnight.",
    },
  });
