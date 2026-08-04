import { t } from "elysia";
import { PaginationMetaDTO, PaginationQueryDTO } from "../../../shared/utils/pagination";
import { AuthorWithPictureDTO, RecipeCardDTO } from "../../recipes/dto/recipes.dto";

/** The user's badge — the same object the auth responses return. */
export const TierDTO = t.Object({
  tier_id: t.Number({ examples: [2] }),
  name: t.String({ description: "Badge label to render.", examples: ["Silver"] }),
  min_points: t.Number({ description: "Points this tier starts at.", examples: [200] }),
});

// ============================================================================
// Request DTOs (doc/api/02-profile.md)
// ============================================================================

/** PATCH /users/me — display_name / password only; username is immutable (AC 6). */
export const UpdateMeDTO = t.Object({
  display_name: t.Optional(t.String({ minLength: 1, maxLength: 100, examples: ["Sak"] })),
  // policy (min 8) enforced in the service so it maps to 400 PASSWORD_POLICY_VIOLATION
  password: t.Optional(
    t.String({
      description:
        "New password, min 8 chars (a shorter one is 400 PASSWORD_POLICY_VIOLATION, not " +
        "a schema error). Send only when changing it — omit to leave it alone.",
    }),
  ),
});
export type UpdateMeInput = typeof UpdateMeDTO.static;

export const AvatarBodyDTO = t.Object({ file: t.File({ type: "image" }) });

export const OwnRecipesQueryDTO = t.Composite([
  PaginationQueryDTO,
  t.Object({
    // omitted -> both published + private (decision 2026-07-10); drafts have /drafts
    status: t.Optional(
      t.Union([t.Literal("published"), t.Literal("private")], {
        description:
          "Omit to get published + private together. Drafts are never here — they have " +
          "their own /users/me/drafts list.",
        examples: ["published"],
      }),
    ),
  }),
]);

// ============================================================================
// Response DTOs
// ============================================================================

export const MeResponseDTO = t.Object({
  user_id: t.Number({ examples: [7] }),
  username: t.String({ description: "Immutable — PATCH cannot change it.", examples: ["sakkarin"] }),
  display_name: t.String({ examples: ["Sak"] }),
  email: t.String({ format: "email", examples: ["a@b.com"] }),
  profile_picture_url: t.Union([t.String(), t.Null()], {
    description: "Public Supabase URL, or null when the user has no avatar.",
  }),
  role: t.Union([t.Literal("user"), t.Literal("admin")], {
    description: "`admin` unlocks the /admin/master/* screens.",
    examples: ["user"],
  }),
  tier: t.Union([TierDTO, t.Null()], {
    description: "null until the user's points reach the lowest tier's min_points.",
  }),
  tier_points: t.Number({
    description:
      "The score behind the badge (ADR-012 + ADR-014): 50 per published recipe, 10 per " +
      "like and 10 per favorite received from OTHER users, 30 per completed cook — both " +
      "as the author and as the cook. Recomputed by a DB trigger, never incremented, so " +
      "unpublishing or an unlike lowers it again. Next-tier progress = this vs the next " +
      "tier's min_points from GET /master/tiers.",
    examples: [260],
  }),
  total_likes_received: t.Number({
    description: "Raw likes across the user's recipes — a display stat, not the tier input.",
    examples: [42],
  }),
  created_at: t.String({ format: "date-time", examples: ["2026-07-09T08:46:51.000Z"] }),
});

export const AvatarResponseDTO = t.Object({
  profile_picture_url: t.String({
    description: "URL of the new avatar — already compressed; the old file is deleted.",
  }),
});

export const CardListResponseDTO = t.Object({
  data: t.Array(RecipeCardDTO),
  pagination: PaginationMetaDTO,
});

/** A recipe the caller started cooking and never confirmed (ADR-014). The card
 *  fields are the usual ones; the author carries an avatar like the cook-mode
 *  screen it resumes into. */
export const CookSessionDTO = t.Composite([
  t.Omit(RecipeCardDTO, ["author"]),
  t.Object({
    author: AuthorWithPictureDTO,
    started_at: t.String({
      format: "date-time",
      description: "When the first step was marked — cook mode itself creates nothing.",
    }),
    updated_at: t.String({
      format: "date-time",
      description: "Last step marked. The list is sorted by this, newest first.",
    }),
    progress: t.Object({
      steps_viewed: t.Number({
        description: "Ordinal positions viewed (1st, 2nd, …), never a raw step_number.",
        examples: [2],
      }),
      total_steps: t.Number({ examples: [5] }),
      resume_step_number: t.Union([t.Number(), t.Null()], {
        description:
          "The step to open. null when every step was viewed and only the confirmation " +
          "at POST /recipes/{id}/cook/complete is left.",
        examples: [3],
      }),
    }),
  }),
]);

export const CookSessionListResponseDTO = t.Object({
  data: t.Array(CookSessionDTO),
  pagination: PaginationMetaDTO,
});
