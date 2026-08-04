import { t } from "elysia";
import { PaginationMetaDTO, PaginationQueryDTO } from "../../../shared/utils/pagination";

// ============================================================================
// Request DTOs (doc/api/03-recipes.md)
// ============================================================================

/** Plain ORDER BY sorts — one SQL expression each (SORT_ORDER in the repo). */
export const RECIPE_SORTS = ["newest", "most_liked", "most_favorited"] as const;
export type RecipeSort = (typeof RECIPE_SORTS)[number];

/** Feed sorts as the client sees them: the plain ones plus the personalized
 *  "recommended" (ADR-013), which needs the caller's affinity profile and so
 *  cannot be a SORT_ORDER entry. */
export const FEED_SORTS = [...RECIPE_SORTS, "recommended"] as const;
export type FeedSort = (typeof FEED_SORTS)[number];

/** ADR-005 — recipe.status check constraint. Stored as plain `text` in the DB
 *  (see doc/supabase/001_schema.sql), so repositories read it back as
 *  `string` — callers assert this literal type at the DB boundary. */
export const RECIPE_STATUSES = ["draft", "published", "private"] as const;
export type RecipeStatus = (typeof RECIPE_STATUSES)[number];
const RecipeStatusDTO = t.Union([
  t.Literal("draft"),
  t.Literal("published"),
  t.Literal("private"),
]);

/** recipe_media.media_type check constraint — same DB-boundary note as above. */
export const MEDIA_TYPES = ["image", "video"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];
const MediaTypeDTO = t.Union([t.Literal("image"), t.Literal("video")]);

export const FeedQueryDTO = t.Composite([
  PaginationQueryDTO,
  t.Object({
    sort: t.Optional(
      t.Union(
        FEED_SORTS.map((s) => t.Literal(s)),
        {
          default: "newest",
          description:
            "`newest` (default) · `most_liked` · `most_favorited` · `recommended`. " +
            "**recommended** (ADR-013) scores published recipes against an affinity " +
            "profile built from the caller's OWN recipes + favorites + likes — never " +
            "from their search history. A brand-new account with no activity gets the " +
            "`newest` ordering back, so the tab is always safe to show.",
          examples: ["recommended"],
        },
      ),
    ),
  }),
]);

const RecipeIdParam = t.Numeric({ minimum: 1, description: "recipe_id.", examples: [10] });
const StepNumberParam = t.Numeric({
  minimum: 1,
  description: "The step's own `step_number` from the recipe — not its position in the array.",
  examples: [1],
});

export const RecipeIdParams = t.Object({ id: RecipeIdParam });

/**
 * One recipe ingredient (decision 2026-07-15 — id-first for the dropdown UI).
 * Ingredient: send `ingredient_id` (picked from the master dropdown) OR `name`
 * (a new free-text name → find-or-created into the master, ADR-001). At least
 * one is required (enforced in the service). If both are sent, `ingredient_id`
 * wins and `name` is ignored. Unit follows the same rule via `unit_id`/
 * `unit_name`, but is fully optional (omit both → no unit). A not-found id → 400;
 * a soft-deleted id is reactivated and used (ADR-003).
 */
const IngredientInputDTO = t.Object({
  ingredient_id: t.Optional(t.Integer({ minimum: 1, examples: [5] })),
  name: t.Optional(t.String({ minLength: 1, maxLength: 150, examples: ["Galangal"] })),
  amount: t.Optional(t.Number({ minimum: 0, examples: [300] })),
  unit_id: t.Optional(t.Integer({ minimum: 1, examples: [2] })),
  unit_name: t.Optional(t.String({ minLength: 1, maxLength: 50, examples: ["gram"] })),
});

/**
 * One recipe equipment (decision 2026-07-15 — id-first, same rule as ingredient).
 * Send `equipment_id` (dropdown pick) OR `name` (new → find-or-created into the
 * master, case-insensitive dedupe). At least one is required (enforced in the
 * service); id wins if both. A not-found id → 400; a soft-deleted id is
 * reactivated and used (ADR-003).
 */
const EquipmentInputDTO = t.Object({
  equipment_id: t.Optional(t.Integer({ minimum: 1, examples: [4] })),
  name: t.Optional(t.String({ minLength: 1, maxLength: 100, examples: ["Air fryer"] })),
});

const StepInputDTO = t.Object({
  step_number: t.Integer({
    minimum: 1,
    description: "Unique within the recipe; gaps are allowed. `steps` is a full replace on PATCH.",
    examples: [1],
  }),
  instruction: t.String({ minLength: 1, examples: ["Boil the water"] }),
  /** Optional time for this step, in minutes (decision 2026-07-29). Never gates
   *  publish and is independent of the recipe-level `cook_time_minutes`.
   *  Omitting it on a PATCH clears it — `steps` is a full replace. */
  duration_minutes: t.Optional(t.Integer({ minimum: 1, examples: [10] })),
  /** Multipart: name of the file part holding this step's image (decision
   *  2026-07-15, replaces the positional `step_image_{n}` key). Reserved names
   *  (data/cover/video/publish) are rejected in the service. */
  image_field: t.Optional(t.String({ minLength: 1, examples: ["step_img_1"] })),
});

/** POST /recipes — draft; every field optional (AC M1-5). PATCH reuses this. */
export const UpsertRecipeDTO = t.Object({
  recipe_name: t.Optional(t.String({ minLength: 1, maxLength: 255, examples: ["Tom Yum Goong"] })),
  description: t.Optional(t.String({ minLength: 1, examples: ["Spicy Thai shrimp soup"] })),
  cook_time_minutes: t.Optional(
    t.Integer({
      minimum: 1,
      description: "Total time for the dish; steps' own duration_minutes need not add up to it.",
      examples: [30],
    }),
  ),
  servings: t.Optional(t.Integer({ minimum: 1, examples: [4] })),
  skill_level_id: t.Optional(
    t.Integer({ minimum: 1, description: "From GET /master/skill-levels.", examples: [1] }),
  ),
  // one or more cooking methods (replace-set semantics, like equipment)
  cooking_method_ids: t.Optional(
    t.Array(t.Integer({ minimum: 1 }), {
      description: "From GET /master/cooking-methods. Replaces the whole set on PATCH.",
      examples: [[2, 5]],
    }),
  ),
  category_id: t.Optional(
    t.Integer({ minimum: 1, description: "From GET /master/categories.", examples: [3] }),
  ),
  equipment: t.Optional(
    t.Array(EquipmentInputDTO, { description: "Replaces the whole set on PATCH." }),
  ),
  ingredients: t.Optional(
    t.Array(IngredientInputDTO, {
      description: "Replaces the whole list on PATCH — send every line, not just the new ones.",
    }),
  ),
  steps: t.Optional(
    t.Array(StepInputDTO, {
      description:
        "Replaces the whole list on PATCH. A step omitted here loses its image, and a " +
        "`duration_minutes` left out is cleared.",
    }),
  ),
});
export type UpsertRecipeInput = typeof UpsertRecipeDTO.static;

/**
 * POST / PATCH /recipes — multipart (decision 2026-07-10, step-image mapping
 * revised 2026-07-15): `data` = JSON string matching UpsertRecipeDTO, plus
 * optional files `cover`, `video`, and one file part per step named by that
 * step's `image_field` in data.steps, plus `publish=true` (create only) to
 * validate + publish in the same request. The step file parts have dynamic,
 * client-chosen names — resolved + validated in the service.
 */
export const MultipartRecipeBodyDTO = t.Object(
  {
    // Elysia auto-parses JSON-looking form values into objects BEFORE validation
    // (found by the live smoke run 2026-07-10) — accept both: the parsed object,
    // or a raw string (e.g. malformed JSON, which the service rejects with a 400)
    data: t.Optional(
      t.Union(
        [
          UpsertRecipeDTO,
          t.String({ description: "JSON string with the recipe fields (old JSON body)" }),
        ],
        {
          description:
            "JSON string of the recipe fields. Give each step an `image_field` = the name " +
            "of the form file part carrying its image (see the `step_img_1` part in the " +
            "example), then add that file part to the same request.",
          examples: [
            JSON.stringify(
              {
                recipe_name: "Tom Yum Goong",
                description: "Spicy Thai shrimp soup",
                cook_time_minutes: 30,
                servings: 4,
                skill_level_id: 1,
                cooking_method_ids: [2, 5],
                category_id: 3,
                equipment: [
                  { equipment_id: 4 }, // picked from the dropdown
                  { name: "Air fryer" }, // typed a new one → created in the master
                ],
                ingredients: [
                  // picked from the dropdown → send ids
                  { ingredient_id: 5, amount: 300, unit_id: 2 },
                  // typed a new one → send names; backend creates them in the master
                  { name: "Galangal", amount: 2, unit_name: "slice" },
                ],
                steps: [
                  { step_number: 1, instruction: "Boil the water", duration_minutes: 5, image_field: "step_img_1" },
                  { step_number: 2, instruction: "Add the shrimp", duration_minutes: 3, image_field: "step_img_2" },
                ],
              },
              null,
              2,
            ),
          ],
        },
      ),
    ),
    cover: t.Optional(
      t.File({
        type: "image",
        description: "Cover photo (≤ 5 MB). Required before a recipe can be published.",
      }),
    ),
    video: t.Optional(t.File({ type: "video", description: "One video per recipe, ≤ 50 MB." })),
    // dynamic per-step image parts (named by each step's image_field) — declared
    // here only so Swagger UI renders file inputs for the example; the real keys
    // are client-chosen and kept via additionalProperties below
    step_img_1: t.Optional(
      t.File({
        type: "image",
        description:
          "Example of a per-step image part. The real part name is whatever that step's " +
          "`image_field` says — any name works, these two are only here so Swagger UI " +
          "renders file pickers.",
      }),
    ),
    step_img_2: t.Optional(t.File({ type: "image" })),
    publish: t.Optional(
      t.Union([t.Boolean(), t.Literal("true"), t.Literal("false")], {
        description:
          "**Create only** — validate and publish in the same request instead of a second " +
          "call. Rejected on PATCH. Fails with 400 INCOMPLETE_RECIPE (with a `details` " +
          "list) if anything required is still missing.",
        examples: ["true"],
      }),
    ),
  },
  // additionalProperties keeps the dynamic, client-named step image File parts —
  // without it Elysia strips unknown multipart keys and step images silently vanish
  { additionalProperties: true },
);

export const VisibilityDTO = t.Object({
  status: t.Union([t.Literal("published"), t.Literal("private")], {
    description:
      "Hide (`private`) or re-show (`published`) an already-published recipe. A `draft` " +
      "cannot be switched here — publish it first (400 otherwise), and there is no way " +
      "back to `draft`.",
    examples: ["private"],
  }),
});
export type VisibilityInput = typeof VisibilityDTO.static;

/** POST /recipes/{id}/media — multipart. is_cover arrives as a string field. */
export const AddMediaDTO = t.Object({
  file: t.File({
    description:
      "Image (≤ 5 MB) or video (≤ 50 MB). Compressed server-side — images come back " +
      "as .webp, so don't cache the filename you uploaded.",
  }),
  type: t.Union([t.Literal("image"), t.Literal("video")], {
    description:
      "Must match the file's real content — a mismatch is a 400. Max one video per " +
      "recipe (409 VIDEO_LIMIT).",
    examples: ["image"],
  }),
  is_cover: t.Optional(
    t.Union([t.Boolean(), t.Literal("true"), t.Literal("false")], {
      description:
        "Make this the cover, replacing the previous one. Publishing requires a cover, " +
        "so the create flow should set it on the first image.",
      examples: ["true"],
    }),
  ),
  sort_order: t.Optional(
    t.Numeric({ minimum: 0, description: "Gallery position, ascending.", examples: [0] }),
  ),
});
export type AddMediaInput = typeof AddMediaDTO.static;

export const MediaIdParams = t.Object({
  id: RecipeIdParam,
  mediaId: t.Numeric({
    minimum: 1,
    description: "media_id from the recipe's `media` array.",
    examples: [3],
  }),
});

export const StepImageParams = t.Object({ id: RecipeIdParam, stepNumber: StepNumberParam });

export const StepImageBodyDTO = t.Object({
  file: t.File({
    type: "image",
    description: "Replaces this step's image; the old file is deleted. ≤ 5 MB.",
  }),
});

/** Cook mode (ADR-014): the path carries a real step_number; the server maps it
 *  to its ordinal position, which is what progress counts. */
export const CookStepParams = t.Object({
  id: RecipeIdParam,
  stepNumber: t.Numeric({
    minimum: 1,
    description:
      "The step the user just finished, by its own `step_number`. Only the **next unseen** " +
      "step is accepted — jumping ahead is 400 STEP_SKIPPED; re-marking an earlier step " +
      "is a no-op, so the call is safe to retry.",
    examples: [1],
  }),
});

// ============================================================================
// Response DTOs
// ============================================================================

const NullableString = t.Union([t.String(), t.Null()]);
const NullableNumber = t.Union([t.Number(), t.Null()]);
const IdName = t.Object({ id: t.Number(), name: t.String() });
const NullableIdName = t.Union([IdName, t.Null()]);

/** One rendered step — shared by recipe detail and cook mode. */
const StepOutputDTO = t.Object({
  step_number: t.Number({
    description: "The author's own numbering. Unique, but NOT guaranteed contiguous (1, 2, 5).",
    examples: [1],
  }),
  instruction: t.String({ examples: ["Boil the water"] }),
  duration_minutes: t.Union([t.Number(), t.Null()], {
    description:
      "Optional time for this one step, independent of the recipe's `cook_time_minutes` " +
      "(they need not add up). null when the author left it blank.",
    examples: [5],
  }),
  image_url: t.Union([t.String(), t.Null()], {
    description: "Public URL of this step's photo; null when it has none.",
    examples: [null],
  }),
});

/** One ingredient line — shared by recipe detail and cook mode. */
const IngredientOutputDTO = t.Object({
  ingredient_id: t.Number({ examples: [5] }),
  name: t.String({ examples: ["Shrimp"] }),
  amount: t.Union([t.Number(), t.Null()], {
    description: "null when the author gave no quantity — render just the name.",
    examples: [300],
  }),
  unit: t.Union([IdName, t.Null()], {
    description: "null when no unit was given. Free text from the author, not a fixed enum.",
    examples: [{ id: 2, name: "gram" }],
  }),
  sort_order: t.Number({ description: "The author's ordering — sort by this.", examples: [0] }),
});

/**
 * The card every list returns — feed, saved, drafts, my posts, both searches.
 * One shape, one component on the UI side.
 */
export const RecipeCardDTO = t.Object(
  {
    recipe_id: t.Number({ examples: [10] }),
    recipe_name: t.Union([t.String(), t.Null()], {
      description: "null only on a draft that has not been named yet.",
      examples: ["ต้มยำกุ้ง"],
    }),
    cover_image_url: t.Union([t.String(), t.Null()], {
      description:
        "Public Supabase URL of the cover image, already compressed to .webp. null when " +
        "the recipe has no cover yet (a draft — publishing requires one).",
      examples: ["https://xxx.supabase.co/storage/v1/object/public/recipe-images/10/cover.webp"],
    }),
    author: t.Object({
      user_id: t.Number({ examples: [7] }),
      display_name: t.String({ examples: ["Aor"] }),
      tier_name: t.Union([t.String(), t.Null()], {
        description: "Badge label (Bronze/Silver/…). null until the user earns a tier.",
        examples: ["Silver"],
      }),
    }),
    like_count: t.Number({
      description: "Live COUNT, never a stored counter (ADR-008) — trust it after any like call.",
      examples: [12],
    }),
    favorite_count: t.Number({ examples: [3] }),
    comment_count: t.Number({
      description: "Soft-deleted comments are excluded.",
      examples: [5],
    }),
    liked_by_me: t.Boolean({
      description: "Whether the caller has liked it — drive the filled/outline heart from this.",
      examples: [false],
    }),
    favorited_by_me: t.Boolean({ examples: [false] }),
    is_owner: t.Boolean({
      description: "Caller is the author — show edit/delete instead of like/favorite.",
      examples: [false],
    }),
    status: t.Union([t.Literal("draft"), t.Literal("published"), t.Literal("private")], {
      description:
        "Lists other than drafts/my-posts only ever return `published`; the drafts and " +
        "my-posts lists are where `draft`/`private` show up.",
      examples: ["published"],
    }),
    published_at: t.Union([t.String(), t.Null()], {
      description: "ISO 8601. null while the recipe has never been published.",
      examples: ["2026-07-30T09:00:00.000Z"],
    }),
  },
  { description: "Recipe card — the shared shape of every recipe list in the API." },
);

/** The author block the single-recipe pages (detail + cook mode) and the
 *  cook-sessions list return — the card lists stay lean and omit the avatar. */
export const AuthorWithPictureDTO = t.Object({
  user_id: t.Number({ examples: [7] }),
  display_name: t.String({ examples: ["Aor"] }),
  tier_name: t.Union([t.String(), t.Null()], {
    description: "Badge label (Bronze/Silver/…). null until the user earns a tier.",
    examples: ["Silver"],
  }),
  profile_picture_url: t.Union([t.String(), t.Null()], {
    description: "Public Supabase URL of the author's avatar. null when they never uploaded one.",
    examples: ["https://xxx.supabase.co/storage/v1/object/public/avatars/7/avatar.webp"],
  }),
});

export const RecipeDetailDTO = t.Composite([
  // the detail page carries a richer author than the card lists do
  t.Omit(RecipeCardDTO, ["author"]),
  t.Object({
    author: AuthorWithPictureDTO,
    description: NullableString,
    cook_time_minutes: NullableNumber,
    servings: NullableNumber,
    skill_level: NullableIdName,
    cooking_methods: t.Array(IdName),
    category: NullableIdName,
    equipment: t.Array(IdName),
    ingredients: t.Array(IngredientOutputDTO),
    steps: t.Array(StepOutputDTO, {
      description: "In ascending step_number. Numbers are unique but may have gaps.",
    }),
    media: t.Array(
      t.Object({
        media_id: t.Number(),
        type: MediaTypeDTO,
        url: t.String(),
        is_cover: t.Boolean(),
        sort_order: t.Number(),
      }),
    ),
  }),
]);

export const FeedResponseDTO = t.Object({
  data: t.Array(RecipeCardDTO),
  pagination: PaginationMetaDTO,
});

// ===== cook mode (ADR-014) =====

const CookStepDTO = StepOutputDTO;

export const CookProgressDTO = t.Object(
  {
    steps_viewed: t.Number({
      description:
        "How many steps have been viewed **in ordinal order** (1st, 2nd, …) — a count, " +
        "NOT a step_number. A recipe numbered 1, 2, 5 is finished at steps_viewed = 3.",
      examples: [2],
    }),
    total_steps: t.Number({ description: "Steps the recipe has.", examples: [5] }),
    resume_step_number: t.Union([t.Number(), t.Null()], {
      description:
        "The real `step_number` to open next — use this for 'continue cooking', never " +
        "`steps_viewed + 1`. null once every step has been viewed.",
      examples: [3],
    }),
    completed_at: t.Union([t.String(), t.Null()], {
      description: "ISO 8601 once the cook confirmed the dish; null while in progress.",
      examples: [null],
    }),
  },
  { description: "Where this user is in this recipe (ADR-014). One row per (recipe, user)." },
);

export const CookModeDTO = t.Object({
  recipe_id: t.Number(),
  recipe_name: NullableString,
  cover_image_url: NullableString,
  cook_time_minutes: NullableNumber,
  servings: NullableNumber,
  author: AuthorWithPictureDTO,
  ingredients: t.Array(IngredientOutputDTO, {
    description: "The full shopping list for the dish — cook mode does not filter it.",
  }),
  steps: t.Array(CookStepDTO, {
    description: "Every step, ascending. Pair with `progress.resume_step_number` to open one.",
  }),
  progress: CookProgressDTO,
});

export const CookCompleteDTO = t.Object({
  progress: CookProgressDTO,
  points_awarded: t.Number({
    description:
      "30 for the cook (the author separately gets 30). **0** when nothing was awarded — " +
      "cooking your own recipe, or completing the same recipe again. The award is " +
      "once per (recipe, user), so a re-cook is a legitimate 0, not an error.",
    examples: [30],
  }),
  tier: t.Object(
    {
      tier_points: t.Number({ description: "The cook's total after the award.", examples: [130] }),
      tier_name: t.Union([t.String(), t.Null()], {
        description: "Recomputed badge — compare with the old one to show a tier-up.",
        examples: ["Silver"],
      }),
    },
    { description: "The caller's own tier after the DB trigger recalculated it." },
  ),
});

export const MediaResponseDTO = t.Object({
  media_id: t.Number({ description: "Use it to DELETE this item later.", examples: [3] }),
  type: MediaTypeDTO,
  url: t.String({ description: "Public URL of the stored (compressed) file." }),
  is_cover: t.Boolean({ examples: [true] }),
  sort_order: t.Number({ examples: [0] }),
});

export const StepImageResponseDTO = t.Object({
  step_number: t.Number({ examples: [1] }),
  image_url: t.String({ description: "Public URL of the step photo just stored." }),
});
