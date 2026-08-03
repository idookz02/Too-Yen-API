/**
 * Global plugins shared across the whole app (CORS, Swagger) — DESIGN_PATTERN.md §4.
 * Per-controller / cross-cutting plugins (auth, etc.) live under src/shared/plugins/.
 */
import { Elysia } from "elysia";
import { cors } from "@elysiajs/cors";
import { swagger } from "@elysiajs/swagger";

const isProduction = process.env.NODE_ENV === "production";

/** Comma-separated allow-list, e.g. CORS_ORIGINS="https://app.too-yen.com,https://staging.too-yen.com" */
const corsOrigins = (process.env.CORS_ORIGINS ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

// Outside production any origin is fine (local web/mobile clients on random ports).
// In production an unset allow-list denies every cross-origin request rather than
// falling back to `*` — a wildcard would let any site call the API from a logged-in
// user's browser. Deny-by-default, not a startup throw: the container still binds a
// port so /healthz passes and this line is visible in the deploy log.
if (isProduction && corsOrigins.length === 0) {
  console.error(
    "[cors] CORS_ORIGINS unset — all cross-origin requests will be denied. " +
      "Set it to your app origin(s), comma-separated.",
  );
}

// Swagger publishes the full API surface, admin routes included. Off in production
// unless explicitly opted in. NOTE: `bun run postman:gen` reads /swagger/json, so it
// needs swagger enabled (it runs locally, where NODE_ENV is not "production").
const swaggerEnabled = !isProduction || process.env.ENABLE_SWAGGER === "true";

const base = new Elysia({ name: "global-plugins" }).use(
  cors({ origin: isProduction ? (corsOrigins.length > 0 ? corsOrigins : false) : true }),
);

export const globalPlugins = !swaggerEnabled
  ? base
  : base
  .use(
    swagger({
      documentation: {
        info: {
          title: "Too-Yen API",
          version: "1.0.0",
          description:
            "Recipe sharing API — Bun + ElysiaJS + Drizzle on Supabase",
        },
        tags: [
          {
            name: "Auth",
            description: "Sign up, login, forgot password (Module 1)",
          },
          {
            name: "Profile",
            description: "My profile, avatar, saved/drafts/own lists (Module 2)",
          },
          {
            name: "Recipes",
            description: "Feed, CRUD, publish/visibility, media (Module 3)",
          },
          {
            name: "Engagement",
            description: "Like, favorite, comments (Module 4)",
          },
          {
            name: "Search",
            description: "Keyword + advanced search, recent, autocomplete (Module 5)",
          },
          {
            name: "Cart",
            description:
              "Shopping cart of the ingredients a recipe needs and you don't have " +
              "(Module 7, ADR-015). Typical UI flow: the user picks what they have on " +
              "the search screen → **POST /cart/missing** with those same ids returns " +
              "what each result recipe is short of → **POST /cart/items** adds the ones " +
              "they tick → **GET /cart** renders the cart grouped by recipe and " +
              "**GET /cart/summary** the one shopping list. Nothing about the user's " +
              "kitchen is stored server-side, so the client must keep the selected " +
              "`ingredient_ids` and send them on every /cart/missing call.",
          },
          {
            name: "Roll",
            description:
              "\"What should I cook today?\" — one press draws a random published recipe " +
              "plus a random quote (Module 8, ADR-016). 5 draws per user per day, " +
              "refilling at Asia/Bangkok midnight; the cap is enforced by the database, " +
              "not by the app counting. **POST /roll** spends a slot, " +
              "**GET /roll/today** replays what was already drawn (free), and " +
              "**GET /roll/quota** returns just the counters for a \"3 left\" badge. " +
              "A draw that fails because nothing is published costs no quota.",
          },
          {
            name: "Admin",
            description: "Admin master-data management (Module 6)",
          },
          {
            name: "Master",
            description: "Public master-data dropdowns (Module 6)",
          },
        ],
        components: {
          securitySchemes: {
            BearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
          },
        },
      },
    }),
  );
