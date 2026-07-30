/**
 * CartService unit tests with an in-memory mock repository (ADR-015).
 * Covers: stateless diff, published-only add, ingredient-must-belong-to-recipe,
 * idempotent add, live-joined quantities, orphan rows, and the rule that
 * quantities never sum across units.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { CartService } from "../src/modules/cart/services/cart.service";
import { AppError } from "../src/shared/utils/errors";
import type {
  CartRepository,
  CartRow,
  RecipeIngredientRow,
} from "../src/modules/cart/repositories/cart.repository";

type Line = {
  recipeId: number;
  ingredientId: number;
  ingredientName: string;
  amount: number | null;
  unitId: number | null;
  unitName: string | null;
  sortOrder: number;
};

type State = {
  recipes: Map<number, { recipeName: string | null; status: string }>;
  lines: Line[];
  cart: Map<string, { recipeId: number; ingredientId: number; createdAt: Date }>;
};

const me = { userId: 1, role: "user" };
const other = { userId: 2, role: "user" };
const key = (u: number, r: number, i: number) => `${u}:${r}:${i}`;

let state: State;
let service: CartService;

const line = (over: Partial<Line> & Pick<Line, "recipeId" | "ingredientId">): Line => ({
  ingredientName: `ing-${over.ingredientId}`,
  amount: null,
  unitId: null,
  unitName: null,
  sortOrder: over.ingredientId,
  ...over,
});

beforeEach(() => {
  state = {
    recipes: new Map([
      [10, { recipeName: "Tom Yum", status: "published" }],
      [12, { recipeName: "Pad Kra Pao", status: "published" }],
      [99, { recipeName: "Secret draft", status: "draft" }],
    ]),
    lines: [
      line({ recipeId: 10, ingredientId: 1, amount: 200, unitId: 7, unitName: "g", sortOrder: 1 }),
      line({ recipeId: 10, ingredientId: 2, sortOrder: 2 }),
      line({ recipeId: 10, ingredientId: 5, amount: 2, unitId: 11, unitName: "ตัว", sortOrder: 3 }),
      line({ recipeId: 12, ingredientId: 3, amount: 100, unitId: 7, unitName: "g", sortOrder: 1 }),
      line({ recipeId: 12, ingredientId: 5, amount: 300, unitId: 7, unitName: "g", sortOrder: 2 }),
      line({ recipeId: 99, ingredientId: 4, sortOrder: 1 }),
    ],
    cart: new Map(),
  };

  const findLine = (recipeId: number, ingredientId: number) =>
    state.lines.find((l) => l.recipeId === recipeId && l.ingredientId === ingredientId);

  const repo = {
    findRecipeStatuses: async (ids: number[]) =>
      ids
        .filter((id) => state.recipes.has(id))
        .map((id) => ({ recipeId: id, ...state.recipes.get(id)! })),

    findRecipeIngredients: async (ids: number[]): Promise<RecipeIngredientRow[]> =>
      state.lines
        .filter((l) => ids.includes(l.recipeId))
        .map((l) => ({ ...l, recipeName: state.recipes.get(l.recipeId)?.recipeName ?? null })),

    addItems: async (userId: number, rows: { recipeId: number; ingredientId: number }[]) => {
      let added = 0;
      for (const r of rows) {
        const k = key(userId, r.recipeId, r.ingredientId);
        if (state.cart.has(k)) continue;
        state.cart.set(k, { ...r, createdAt: new Date("2026-07-30T10:00:00Z") });
        added++;
      }
      return added;
    },

    findExisting: async (userId: number, recipeIds: number[]) =>
      [...state.cart.entries()]
        .filter(([k, v]) => k.startsWith(`${userId}:`) && recipeIds.includes(v.recipeId))
        .map(([, v]) => ({ recipeId: v.recipeId, ingredientId: v.ingredientId })),

    listCart: async (userId: number, recipeId?: number): Promise<CartRow[]> =>
      [...state.cart.entries()]
        .filter(([k]) => k.startsWith(`${userId}:`))
        .map(([, v]) => v)
        .filter((v) => recipeId === undefined || v.recipeId === recipeId)
        .map((v) => {
          const l = findLine(v.recipeId, v.ingredientId); // undefined = orphan
          return {
            recipeId: v.recipeId,
            recipeName: state.recipes.get(v.recipeId)?.recipeName ?? null,
            ingredientId: v.ingredientId,
            ingredientName: l?.ingredientName ?? `ing-${v.ingredientId}`,
            amount: l?.amount ?? null,
            unitId: l?.unitId ?? null,
            unitName: l?.unitName ?? null,
            createdAt: v.createdAt,
          };
        }),

    countItems: async (userId: number) =>
      [...state.cart.keys()].filter((k) => k.startsWith(`${userId}:`)).length,

    deleteItem: async (userId: number, recipeId: number, ingredientId: number) => {
      state.cart.delete(key(userId, recipeId, ingredientId));
    },

    deleteRecipeGroup: async (userId: number, recipeId: number) => {
      for (const [k, v] of state.cart) {
        if (k.startsWith(`${userId}:`) && v.recipeId === recipeId) state.cart.delete(k);
      }
    },
  } as unknown as CartRepository;

  service = new CartService({ repo });
});

const expectStatus = async (fn: () => Promise<unknown>, status: number) => {
  try {
    await fn();
    throw new Error("expected the call to throw");
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).statusCode).toBe(status);
  }
};

// ===== 1. POST /cart/missing =====

describe("missing", () => {
  it("returns only what the caller does not already have", async () => {
    const res = await service.missing({ recipe_ids: [10], ingredient_ids: [1] }, me);
    const r = res.data[0]!;
    expect(r.total_count).toBe(3);
    expect(r.have_count).toBe(1);
    expect(r.missing.map((m) => m.ingredient_id)).toEqual([2, 5]);
    expect(r.missing[1]).toMatchObject({ amount: 2, unit_name: "ตัว" });
  });

  it("treats an empty pantry as everything missing", async () => {
    const res = await service.missing({ recipe_ids: [10], ingredient_ids: [] }, me);
    expect(res.data[0]!.missing_count).toBe(3);
  });

  it("keeps the caller's recipe order and omits unpublished/unknown ids", async () => {
    const res = await service.missing(
      { recipe_ids: [12, 99, 10, 404], ingredient_ids: [] },
      me,
    );
    expect(res.data.map((d) => d.recipe_id)).toEqual([12, 10]);
  });

  it("flags items already in the cart", async () => {
    await service.addItems({ items: [{ recipe_id: 10, ingredient_ids: [2] }] }, me);
    const res = await service.missing({ recipe_ids: [10], ingredient_ids: [] }, me);
    const flags = Object.fromEntries(res.data[0]!.missing.map((m) => [m.ingredient_id, m.in_cart]));
    expect(flags).toEqual({ 1: false, 2: true, 5: false });
  });

  it("does not leak another user's cart into in_cart", async () => {
    await service.addItems({ items: [{ recipe_id: 10, ingredient_ids: [2] }] }, other);
    const res = await service.missing({ recipe_ids: [10], ingredient_ids: [] }, me);
    expect(res.data[0]!.missing.every((m) => !m.in_cart)).toBe(true);
  });
});

// ===== 2. POST /cart/items =====

describe("addItems", () => {
  it("adds per recipe and is idempotent", async () => {
    const first = await service.addItems(
      { items: [{ recipe_id: 10, ingredient_ids: [1, 2] }, { recipe_id: 12, ingredient_ids: [3] }] },
      me,
    );
    expect(first).toEqual({ added: 3, skipped: 0, total_items: 3 });

    const again = await service.addItems({ items: [{ recipe_id: 10, ingredient_ids: [1, 2] }] }, me);
    expect(again).toEqual({ added: 0, skipped: 2, total_items: 3 });
  });

  it("dedupes ingredient ids inside one item", async () => {
    const res = await service.addItems({ items: [{ recipe_id: 10, ingredient_ids: [1, 1] }] }, me);
    expect(res).toEqual({ added: 1, skipped: 0, total_items: 1 });
  });

  it("rejects an ingredient that is not part of the recipe", async () => {
    await expectStatus(
      () => service.addItems({ items: [{ recipe_id: 10, ingredient_ids: [3] }] }, me),
      400,
    );
    expect(state.cart.size).toBe(0); // nothing partially written
  });

  it("rejects an unpublished recipe", async () => {
    await expectStatus(
      () => service.addItems({ items: [{ recipe_id: 99, ingredient_ids: [4] }] }, me),
      400,
    );
  });

  it("rejects an unknown recipe", async () => {
    await expectStatus(
      () => service.addItems({ items: [{ recipe_id: 404, ingredient_ids: [1] }] }, me),
      400,
    );
  });

  it("rejects a repeated recipe_id", async () => {
    await expectStatus(
      () =>
        service.addItems(
          { items: [{ recipe_id: 10, ingredient_ids: [1] }, { recipe_id: 10, ingredient_ids: [2] }] },
          me,
        ),
      400,
    );
  });
});

// ===== 3. GET /cart =====

describe("getCart", () => {
  beforeEach(async () => {
    await service.addItems(
      { items: [{ recipe_id: 10, ingredient_ids: [1, 5] }, { recipe_id: 12, ingredient_ids: [3] }] },
      me,
    );
  });

  it("groups by recipe with live quantities", async () => {
    const res = await service.getCart({}, me);
    expect(res.total_items).toBe(3);
    expect(res.data.map((g) => g.recipe_id)).toEqual([10, 12]);
    expect(res.data[0]!).toMatchObject({ recipe_name: "Tom Yum", item_count: 2 });
    expect(res.data[0]!.items[0]).toMatchObject({ amount: 200, unit_name: "g" });
  });

  it("narrows to one recipe", async () => {
    const res = await service.getCart({ recipe_id: 12 }, me);
    expect(res.data).toHaveLength(1);
    expect(res.data[0]!.recipe_id).toBe(12);
  });

  it("reflects an edited recipe amount without touching the cart", async () => {
    state.lines.find((l) => l.recipeId === 10 && l.ingredientId === 1)!.amount = 2000;
    const res = await service.getCart({ recipe_id: 10 }, me);
    expect(res.data[0]!.items[0]!.amount).toBe(2000);
  });

  it("keeps an orphaned row visible with a null amount", async () => {
    state.lines = state.lines.filter((l) => !(l.recipeId === 10 && l.ingredientId === 1));
    const res = await service.getCart({ recipe_id: 10 }, me);
    const orphan = res.data[0]!.items.find((i) => i.ingredient_id === 1)!;
    expect(orphan).toMatchObject({ amount: null, unit_id: null, unit_name: null });
  });

  it("never returns another user's rows", async () => {
    expect((await service.getCart({}, other)).total_items).toBe(0);
  });
});

// ===== 4. GET /cart/summary =====

describe("getSummary", () => {
  it("sums only within the same unit and keeps unquantified lines apart", async () => {
    // ingredient 5: 2 ตัว from recipe 10, 300 g from recipe 12
    await service.addItems(
      { items: [{ recipe_id: 10, ingredient_ids: [5, 2] }, { recipe_id: 12, ingredient_ids: [5] }] },
      me,
    );
    const res = await service.getSummary(me);
    const shrimp = res.data.find((d) => d.ingredient_id === 5)!;
    expect(shrimp.recipe_count).toBe(2);
    expect(shrimp.quantities).toHaveLength(2);
    expect(shrimp.quantities).toEqual(
      expect.arrayContaining([
        { amount: 2, unit_id: 11, unit_name: "ตัว" },
        { amount: 300, unit_id: 7, unit_name: "g" },
      ]),
    );

    const noAmount = res.data.find((d) => d.ingredient_id === 2)!;
    expect(noAmount.quantities).toEqual([{ amount: null, unit_id: null, unit_name: null }]);
  });

  it("adds two amounts that share a unit", async () => {
    state.lines.find((l) => l.recipeId === 12 && l.ingredientId === 5)!.unitId = 11;
    state.lines.find((l) => l.recipeId === 12 && l.ingredientId === 5)!.unitName = "ตัว";
    await service.addItems(
      { items: [{ recipe_id: 10, ingredient_ids: [5] }, { recipe_id: 12, ingredient_ids: [5] }] },
      me,
    );
    const res = await service.getSummary(me);
    expect(res.data[0]!.quantities).toEqual([{ amount: 302, unit_id: 11, unit_name: "ตัว" }]);
  });

  it("is empty for an empty cart", async () => {
    expect(await service.getSummary(me)).toEqual({ data: [], total_ingredients: 0 });
  });
});

// ===== 5. DELETE =====

describe("remove", () => {
  beforeEach(async () => {
    await service.addItems(
      { items: [{ recipe_id: 10, ingredient_ids: [1, 2] }, { recipe_id: 12, ingredient_ids: [3] }] },
      me,
    );
  });

  it("removes one item and is idempotent", async () => {
    await service.removeItem(10, 1, me);
    await service.removeItem(10, 1, me); // no throw
    expect((await service.getCart({}, me)).total_items).toBe(2);
  });

  it("clears a whole recipe group, leaving the others", async () => {
    await service.removeRecipeGroup(10, me);
    const res = await service.getCart({}, me);
    expect(res.total_items).toBe(1);
    expect(res.data[0]!.recipe_id).toBe(12);
  });

  it("cannot delete another user's rows", async () => {
    await service.removeRecipeGroup(10, other);
    expect((await service.getCart({}, me)).total_items).toBe(3);
  });
});
