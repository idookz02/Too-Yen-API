/**
 * Pagination helpers — doc/api/README.md conventions:
 * `?page=1&limit=20` (default limit 20, max 100), responses wrapped as
 * `{ data, pagination: { page, limit, total, total_pages } }`.
 */
import { t } from "elysia";

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

/** Reusable query-string schema for list endpoints. */
export const PaginationQueryDTO = t.Object({
  page: t.Optional(
    t.Numeric({
      minimum: 1,
      default: 1,
      description: "1-based page number. Out-of-range pages return an empty `data`, not a 404.",
      examples: [1],
    }),
  ),
  limit: t.Optional(
    t.Numeric({
      minimum: 1,
      default: DEFAULT_LIMIT,
      description: `Rows per page. Values above ${MAX_LIMIT} are clamped to ${MAX_LIMIT}, not rejected.`,
      examples: [DEFAULT_LIMIT],
    }),
  ),
});

export type PaginationInput = { page?: number; limit?: number };

export type Pagination = {
  page: number;
  limit: number;
  total: number;
  total_pages: number;
};

/** Clamp raw query values into safe page/limit/offset. */
export function parsePagination(input: PaginationInput = {}) {
  const page = Math.max(1, Math.trunc(input.page ?? 1) || 1);
  const rawLimit = Math.trunc(input.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT;
  const limit = Math.min(MAX_LIMIT, Math.max(1, rawLimit));
  return { page, limit, offset: (page - 1) * limit };
}

/** Build the `{ data, pagination }` envelope. */
export function paginated<T>(
  data: T[],
  page: number,
  limit: number,
  total: number,
): { data: T[]; pagination: Pagination } {
  return {
    data,
    pagination: {
      page,
      limit,
      total,
      total_pages: Math.ceil(total / limit),
    },
  };
}

/** Response schema factory for Swagger: `{ data: T[], pagination }`. */
export const PaginatedDTO = <T extends Parameters<typeof t.Array>[0]>(item: T) =>
  t.Object({
    data: t.Array(item),
    pagination: PaginationMetaDTO,
  });

/** `{ page, limit, total, total_pages }` — identical on every paginated list. */
export const PaginationMetaDTO = t.Object({
  page: t.Number({ description: "Page that was returned.", examples: [1] }),
  limit: t.Number({ description: "Rows per page actually applied (after clamping).", examples: [20] }),
  total: t.Number({ description: "Total matching rows across all pages.", examples: [153] }),
  total_pages: t.Number({
    description: "ceil(total / limit) — 0 when there are no rows at all.",
    examples: [8],
  }),
});
