import { t } from "elysia";
import { MASTER_TYPES } from "../../masters/dto/masters.dto";

// ============================================================================
// Request DTOs (doc/api/06-admin-master.md)
// ============================================================================

export { MASTER_TYPES };
export const MasterTypeParams = t.Object({
  type: t.Union(
    MASTER_TYPES.map((v) => t.Literal(v)),
    { description: "Master-data type" },
  ),
});
export const MasterEntryParams = t.Object({
  type: t.Union(MASTER_TYPES.map((v) => t.Literal(v))),
  id: t.Numeric({ minimum: 1 }),
});

export const AdminListQueryDTO = t.Object({
  include_inactive: t.Optional(
    t.Union([t.Boolean(), t.Literal("true"), t.Literal("false")], {
      description:
        "Include soft-deleted entries (is_active = false). Default false. The admin " +
        "screen needs true to let someone reactivate an entry.",
      examples: [true],
    }),
  ),
});

export const CreateMasterDTO = t.Object({
  name: t.String({
    minLength: 1,
    maxLength: 100,
    description:
      "Case-insensitively unique. A name matching a **soft-deleted** entry reactivates " +
      "that row and returns it (ADR-003) — so the UI may get back an existing id instead " +
      "of a new one. A clash with an ACTIVE entry is 409 DUPLICATE_ENTRY.",
    examples: ["Expert"],
  }),
  // tiers only (ADR-012) — required for tiers, rejected implicitly elsewhere
  min_points: t.Optional(
    t.Integer({
      minimum: 0,
      description: "**Required for `type=tiers`**, meaningless for the other types.",
      examples: [500],
    }),
  ),
});
export type CreateMasterInput = typeof CreateMasterDTO.static;

export const UpdateMasterDTO = t.Object({
  name: t.Optional(
    t.String({ minLength: 1, maxLength: 100, description: "Same uniqueness rules as create." }),
  ),
  min_points: t.Optional(t.Integer({ minimum: 0, description: "tiers only." })),
});
export type UpdateMasterInput = typeof UpdateMasterDTO.static;

export const UpdateStatusDTO = t.Object({
  is_active: t.Boolean({
    description: "Toggle active (true) / inactive (false, soft delete)",
    examples: [false],
  }),
});
export type UpdateStatusInput = typeof UpdateStatusDTO.static;

// ============================================================================
// Response DTOs
// ============================================================================

export const AdminMasterItemDTO = t.Object({
  id: t.Number({ examples: [1] }),
  name: t.String({ examples: ["Expert"] }),
  is_active: t.Boolean({
    description: "false = soft-deleted. Still listed when include_inactive=true.",
    examples: [true],
  }),
  in_use_count: t.Number({
    description:
      "Recipes (or users, for tiers) referencing this entry — show it in the delete " +
      "confirmation (AC 7). Deleting is a soft delete, so it never breaks those rows.",
    examples: [12],
  }),
  used: t.Boolean({ description: "in_use_count > 0, precomputed.", examples: [true] }),
  icon_url: t.Union([t.String(), t.Null()], {
    description:
      "Public URL of the entry's icon (decision 2026-07-29), or null. Upload/replace with " +
      "PUT …/{id}/icon, clear with DELETE …/{id}/icon.",
    examples: [null],
  }),
  created_at: t.String({ format: "date-time", examples: ["2026-07-09T08:46:51.000Z"] }),
  min_points: t.Optional(t.Number({ description: "tiers only.", examples: [500] })),
});

/** PUT /admin/master/{type}/{id}/icon — one image, replaces any existing icon. */
export const MasterIconBodyDTO = t.Object({
  file: t.File({
    type: "image",
    description:
      "One image; replaces any existing icon and deletes the old file. Compressed " +
      "server-side, so the stored icon is .webp regardless of what was uploaded.",
  }),
});

export const AdminMasterListDTO = t.Object({ data: t.Array(AdminMasterItemDTO) });

export const MasterTypesResponseDTO = t.Object({
  types: t.Array(t.String(), { examples: [[...MASTER_TYPES]] }),
});
