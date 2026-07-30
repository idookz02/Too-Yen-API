import { Elysia, t } from "elysia";
import { authPlugin } from "../../shared/plugins/auth.plugin";
import { cartService } from "./services/cart.service";
import {
  AddCartItemsDTO,
  AddCartResponseDTO,
  CartItemParams,
  CartQueryDTO,
  CartRecipeParams,
  CartResponseDTO,
  CartSummaryResponseDTO,
  MissingIngredientsDTO,
  MissingResponseDTO,
} from "./dto/cart.dto";

/**
 * Module 7 — Cart (doc/api/07-cart.md, ADR-015). Bearer on all routes;
 * the cart is always the caller's own — user_id comes from the JWT, never the body.
 */
export const cartController = new Elysia({ prefix: "/cart" })
  .use(authPlugin)

  // ===== 1. what am I missing? =====
  .post("/missing", ({ body, currentUser }) => cartService.missing(body, currentUser), {
    body: MissingIngredientsDTO,
    response: { 200: MissingResponseDTO },
    detail: {
      tags: ["Cart"],
      summary: "Diff searched recipes against the ingredients I have",
      description:
        "Stateless — send back the same `ingredient_ids` you searched with; nothing is " +
        "stored as a pantry. Returns, per recipe, the ingredients it needs that are not " +
        "in that list, with the recipe's amount/unit and an `in_cart` flag. Recipe ids " +
        "that are missing or not published are omitted from `data` (a search result can " +
        "go stale, and answering for a draft would leak its ingredient list). " +
        "Response order follows the order the recipe ids were sent in.",
    },
  })

  // ===== 2. add the missing ones, grouped per recipe =====
  .post("/items", ({ body, currentUser }) => cartService.addItems(body, currentUser), {
    body: AddCartItemsDTO,
    response: { 200: AddCartResponseDTO },
    detail: {
      tags: ["Cart"],
      summary: "Add missing ingredients to the cart",
      description:
        "`{ items: [{ recipe_id, ingredient_ids }] }` — recipe A's missing 1,2 and " +
        "recipe B's missing 3,4 in one call. Idempotent: re-adding counts as `skipped`, " +
        "not an error. `400 VALIDATION_ERROR` when a recipe is not published, when a " +
        "recipe_id repeats, or when an ingredient is not part of that recipe.",
    },
  })

  // ===== 3. my cart, grouped by recipe =====
  .get("/", ({ query, currentUser }) => cartService.getCart(query, currentUser), {
    query: CartQueryDTO,
    response: { 200: CartResponseDTO },
    detail: {
      tags: ["Cart"],
      summary: "Get the cart grouped by recipe",
      description:
        "Not paginated (a cart is small). Optional `?recipe_id=` narrows to one group. " +
        "amount/unit are joined live from the recipe, so editing the recipe updates the " +
        "cart; an ingredient the author later removed still shows, with null amount/unit.",
    },
  })

  // ===== 4. everything, across recipes =====
  .get("/summary", ({ currentUser }) => cartService.getSummary(currentUser), {
    response: { 200: CartSummaryResponseDTO },
    detail: {
      tags: ["Cart"],
      summary: "Shopping list across every recipe in the cart",
      description:
        "One entry per ingredient with `recipe_count` and a list of `quantities`. " +
        "Amounts are summed only within the SAME unit — '200 g' and '2 ตัว' cannot add " +
        "up, and lines with no amount form their own null entry (ADR-015). No unit " +
        "conversion is attempted. Not paginated: a partial summary is not a summary.",
    },
  })

  // ===== 5. remove =====
  .delete(
    "/recipes/:recipeId/items/:ingredientId",
    async ({ params, currentUser, set }) => {
      await cartService.removeItem(params.recipeId, params.ingredientId, currentUser);
      set.status = 204;
    },
    {
      params: CartItemParams,
      response: { 204: t.Void() },
      detail: {
        tags: ["Cart"],
        summary: "Remove one ingredient from a recipe's group",
        description: "Idempotent — 204 even if it was not in the cart.",
      },
    },
  )
  .delete(
    "/recipes/:recipeId",
    async ({ params, currentUser, set }) => {
      await cartService.removeRecipeGroup(params.recipeId, currentUser);
      set.status = 204;
    },
    {
      params: CartRecipeParams,
      response: { 204: t.Void() },
      detail: {
        tags: ["Cart"],
        summary: "Clear one recipe's group",
        description: "Idempotent — 204 even if the group was already empty.",
      },
    },
  );
