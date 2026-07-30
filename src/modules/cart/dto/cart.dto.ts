import { t } from "elysia";

// ============================================================================
// Request DTOs (doc/api/07-cart.md)
// ============================================================================

/** POST /cart/missing — stateless diff: what the caller has vs what recipes need. */
export const MissingIngredientsDTO = t.Object(
  {
    recipe_ids: t.Array(t.Integer({ minimum: 1 }), {
      minItems: 1,
      maxItems: 50,
      description:
        "The recipes to check — send the search results in the order they are shown; " +
        "the response keeps that order. Ids that do not exist or are not published are " +
        "left out of the response instead of failing the call.",
      examples: [[10, 12]],
    }),
    ingredient_ids: t.Array(t.Integer({ minimum: 1 }), {
      maxItems: 200,
      default: [],
      description:
        "What the user already has — the same list they searched with. Nothing is stored " +
        "server-side, so the client must resend it every time. Empty = everything counts " +
        "as missing.",
      examples: [[5, 8]],
    }),
  },
  { description: "Diff any number of searched recipes against the caller's ingredients." },
);
export type MissingIngredientsInput = typeof MissingIngredientsDTO.static;

/** POST /cart/items — add missing ingredients, grouped per recipe. */
export const AddCartItemsDTO = t.Object(
  {
    items: t.Array(
      t.Object({
        recipe_id: t.Integer({ minimum: 1, examples: [10] }),
        ingredient_ids: t.Array(t.Integer({ minimum: 1 }), {
          minItems: 1,
          maxItems: 200,
          description: "Must all be ingredients of that recipe, else 400.",
          examples: [[1, 2]],
        }),
      }),
      {
        minItems: 1,
        maxItems: 50,
        description: "One entry per recipe. A recipe_id must not repeat — merge it client-side.",
        examples: [
          [
            { recipe_id: 10, ingredient_ids: [1, 2] },
            { recipe_id: 12, ingredient_ids: [3, 4] },
          ],
        ],
      },
    ),
  },
  { description: "Add each recipe's missing ingredients in one call." },
);
export type AddCartItemsInput = typeof AddCartItemsDTO.static;

export const CartQueryDTO = t.Object({
  recipe_id: t.Optional(
    t.Numeric({
      minimum: 1,
      description: "Narrow to a single recipe's group. Omit for the whole cart.",
      examples: [10],
    }),
  ),
});

export const CartRecipeParams = t.Object({
  recipeId: t.Numeric({ minimum: 1, description: "Recipe whose cart group to act on." }),
});
export const CartItemParams = t.Object({
  recipeId: t.Numeric({ minimum: 1, description: "Recipe the item was added from." }),
  ingredientId: t.Numeric({ minimum: 1, description: "Ingredient to remove from that group." }),
});

// ============================================================================
// Response DTOs
// ============================================================================

/** amount/unit are null when the recipe left them blank, or when the row is an
 *  orphan (author removed the ingredient from the recipe after it was added). */
const QuantityFields = {
  amount: t.Union([t.Number(), t.Null()], {
    description:
      "How much the recipe calls for. **null** when the recipe left it blank, or when the " +
      "author has since removed this ingredient from the recipe — render the row without a " +
      "quantity rather than hiding it.",
    examples: [200],
  }),
  unit_id: t.Union([t.Number(), t.Null()], { examples: [7] }),
  unit_name: t.Union([t.String(), t.Null()], {
    description: "Display label as the author typed it — free text, not a fixed enum.",
    examples: ["g"],
  }),
};

export const MissingIngredientDTO = t.Object({
  ingredient_id: t.Number({ examples: [1] }),
  name: t.String({ examples: ["Lemongrass"] }),
  ...QuantityFields,
  in_cart: t.Boolean({
    description:
      "Already in this user's cart for this recipe — show it as added instead of offering " +
      "the add button again.",
    examples: [false],
  }),
});

export const MissingRecipeDTO = t.Object({
  recipe_id: t.Number({ examples: [10] }),
  recipe_name: t.Union([t.String(), t.Null()], { examples: ["ต้มยำกุ้ง"] }),
  total_count: t.Number({ description: "Ingredients the recipe needs in total.", examples: [6] }),
  have_count: t.Number({ description: "How many the caller already has.", examples: [2] }),
  missing_count: t.Number({ description: "= total_count - have_count.", examples: [4] }),
  missing: t.Array(MissingIngredientDTO, {
    description: "In the recipe's own ingredient order.",
  }),
});

export const MissingResponseDTO = t.Object(
  { data: t.Array(MissingRecipeDTO) },
  {
    description:
      "One entry per requested recipe, in the order the ids were sent. Not paginated.",
  },
);

export const CartItemDTO = t.Object({
  ingredient_id: t.Number({ examples: [1] }),
  name: t.String({ examples: ["Lemongrass"] }),
  ...QuantityFields,
  created_at: t.String({ format: "date-time", examples: ["2026-07-30T10:00:00.000Z"] }),
});

export const CartGroupDTO = t.Object({
  recipe_id: t.Number({ examples: [10] }),
  recipe_name: t.Union([t.String(), t.Null()], { examples: ["ต้มยำกุ้ง"] }),
  item_count: t.Number({ examples: [2] }),
  items: t.Array(CartItemDTO, {
    description:
      "Ordered by the recipe's own ingredient order; rows with no quantity come last.",
  }),
});

/** No pagination: a cart is small and the summary must cover every row. */
export const CartResponseDTO = t.Object(
  {
    data: t.Array(CartGroupDTO, { description: "One group per recipe. Not paginated." }),
    total_items: t.Number({ description: "Rows across every group — the cart badge.", examples: [2] }),
  },
  { description: "The cart grouped by the recipe each item came from." },
);

export const AddCartResponseDTO = t.Object({
  added: t.Number({ description: "Rows actually inserted.", examples: [3] }),
  skipped: t.Number({
    description: "Already in the cart — re-adding is a no-op, not an error.",
    examples: [1],
  }),
  total_items: t.Number({ description: "Whole cart size after the write.", examples: [12] }),
});

/** Quantities never cross units — "200 g" and "2 ตัว" stay separate entries (ADR-015). */
export const SummaryQuantityDTO = t.Object({
  amount: t.Union([t.Number(), t.Null()], {
    description: "null = needed, quantity unspecified.",
    examples: [200],
  }),
  unit_id: t.Union([t.Number(), t.Null()], { examples: [7] }),
  unit_name: t.Union([t.String(), t.Null()], { examples: ["g"] }),
});

export const CartSummaryItemDTO = t.Object({
  ingredient_id: t.Number({ examples: [5] }),
  name: t.String({ examples: ["Shrimp"] }),
  recipe_count: t.Number({
    description: "How many recipes in the cart need it — always meaningful, lead with this.",
    examples: [3],
  }),
  quantities: t.Array(SummaryQuantityDTO, {
    description:
      "One entry per unit. Amounts are summed ONLY within an identical unit — '200 g' and " +
      "'2 ตัว' cannot add up, so render this as a list ('200 g + 2 ตัว'), never as one number. " +
      "No unit conversion is attempted.",
    examples: [
      [
        { amount: 200, unit_id: 7, unit_name: "g" },
        { amount: 2, unit_id: 11, unit_name: "ตัว" },
      ],
    ],
  }),
});

export const CartSummaryResponseDTO = t.Object(
  {
    data: t.Array(CartSummaryItemDTO, { description: "Sorted by ingredient name." }),
    total_ingredients: t.Number({ examples: [1] }),
  },
  { description: "One shopping list across every recipe in the cart. Not paginated." },
);
