import { t } from "elysia";

/** The master-data resource types (doc/api/06-admin-master.md). */
export const MASTER_TYPES = [
  "skill-levels",
  "cooking-methods",
  "categories",
  "equipment",
  "ingredients",
  "units",
  "tiers",
] as const;

export const MasterTypeParams = t.Object({
  type: t.Union(
    MASTER_TYPES.map((v) => t.Literal(v)),
    { description: "Master-data type", examples: ["skill-levels"] },
  ),
});
export type MasterTypeParam = (typeof MASTER_TYPES)[number];

export const MasterItemDTO = t.Object(
  {
    id: t.Number({
      description: "Send this back as skill_level_id / category_id / ingredient_id / …",
      examples: [1],
    }),
    name: t.String({ examples: ["Beginner"] }),
    is_active: t.Boolean({
      description:
        "Always true on the public /master/{type} list (soft-deleted rows are hidden). " +
        "The admin list can show false when asked with include_inactive.",
      examples: [true],
    }),
    icon_url: t.Union([t.String(), t.Null()], {
      description:
        "Public URL of the entry's icon (decision 2026-07-29), or **null** — icons are " +
        "optional per entry, so the UI needs a fallback for every dropdown row.",
      examples: [null],
    }),
    created_at: t.String({ format: "date-time", examples: ["2026-07-09T08:46:51.000Z"] }),
    // present only for tiers (ADR-012)
    min_points: t.Optional(
      t.Number({
        description:
          "**Only present for `type=tiers`** — the points threshold the tier starts at. " +
          "Pair it with the user's `tier_points` to draw next-tier progress.",
        examples: [500],
      }),
    ),
  },
  { description: "One master-data entry — the shape every dropdown in the app is built from." },
);

export const MasterListResponseDTO = t.Object(
  { data: t.Array(MasterItemDTO) },
  {
    description:
      "Active master-data entries for dropdowns, ordered by name (tiers by min_points). " +
      "Not paginated — these tables are small and the UI wants the whole list.",
  },
);
