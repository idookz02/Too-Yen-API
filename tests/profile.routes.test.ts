/**
 * Profile route wiring — every path registered under /api/v1 and behind
 * authPlugin (401 before any repository call, so no DB is needed), plus the
 * response schemas that carry fields no card list has: Elysia normalizes
 * responses against the schema, so a field the DTO forgets is silently
 * stripped on the wire and no service-level test can see it.
 */
import { describe, expect, it } from "bun:test";
import { Elysia } from "elysia";
import type { TSchema } from "@sinclair/typebox";
import { app } from "../src/index";
import { CookSessionListResponseDTO } from "../src/modules/profile/dto/profile.dto";
import { CookModeDTO, RecipeDetailDTO } from "../src/modules/recipes/dto/recipes.dto";

const req = (path: string, init?: RequestInit) =>
  app.handle(new Request(`http://localhost${path}`, init));

const paths = [
  "/api/v1/users/me",
  "/api/v1/users/me/saved-recipes",
  "/api/v1/users/me/drafts",
  "/api/v1/users/me/recipes",
  "/api/v1/users/me/cook-sessions",
];

const author = {
  user_id: 7,
  display_name: "Aor",
  tier_name: "Silver",
  profile_picture_url: "https://cdn.test/avatars/7/me.webp",
};

const card = {
  recipe_id: 10,
  recipe_name: "ต้มยำกุ้ง",
  cover_image_url: null,
  author,
  like_count: 0,
  favorite_count: 0,
  comment_count: 0,
  liked_by_me: false,
  favorited_by_me: false,
  is_owner: false,
  status: "published" as const,
  published_at: "2026-07-30T09:00:00.000Z",
};

/** Round-trip a payload through a throwaway route declaring `schema`, so the
 *  assertion sees exactly what a client would receive after normalization. */
const through = async <T>(schema: TSchema, payload: T): Promise<T> => {
  const probe = new Elysia().get("/probe", (() => payload) as never, {
    response: { 200: schema as never },
  });
  const res = await probe.handle(new Request("http://localhost/probe"));
  return (await res.json()) as T;
};

describe("profile routes", () => {
  for (const path of paths) {
    it(`GET ${path} is registered and requires a token`, async () => {
      const res = await req(path);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({
        error: { code: "UNAUTHENTICATED", message: "Missing Authorization Bearer token" },
      });
    });
  }
});

describe("cook-sessions response schema", () => {
  it("keeps the progress block, both timestamps and the author avatar", async () => {
    const payload = {
      data: [
        {
          ...card,
          started_at: "2026-08-04T09:00:00.000Z",
          updated_at: "2026-08-04T09:12:00.000Z",
          progress: { steps_viewed: 2, total_steps: 5, resume_step_number: 3 },
        },
      ],
      pagination: { page: 1, limit: 20, total: 1, total_pages: 1 },
    };
    expect(await through(CookSessionListResponseDTO, payload)).toEqual(payload);
  });

  it("keeps a null resume_step_number (all steps viewed, confirmation left)", async () => {
    const payload = {
      data: [
        {
          ...card,
          started_at: "2026-08-04T09:00:00.000Z",
          updated_at: "2026-08-04T09:12:00.000Z",
          progress: { steps_viewed: 5, total_steps: 5, resume_step_number: null },
        },
      ],
      pagination: { page: 1, limit: 20, total: 1, total_pages: 1 },
    };
    expect(await through(CookSessionListResponseDTO, payload)).toEqual(payload);
  });
});

describe("single-recipe author schemas", () => {
  const detail = {
    ...card,
    description: null,
    cook_time_minutes: null,
    servings: null,
    skill_level: null,
    cooking_methods: [],
    category: null,
    equipment: [],
    ingredients: [],
    steps: [],
    media: [],
  };

  it("recipe detail keeps the author avatar", async () => {
    expect(await through(RecipeDetailDTO, detail)).toEqual(detail);
  });

  it("cook mode keeps the author avatar", async () => {
    const cook = {
      recipe_id: 10,
      recipe_name: "ต้มยำกุ้ง",
      cover_image_url: null,
      cook_time_minutes: 30,
      servings: 4,
      author,
      ingredients: [],
      steps: [],
      progress: {
        steps_viewed: 0,
        total_steps: 0,
        resume_step_number: null,
        completed_at: null,
      },
    };
    expect(await through(CookModeDTO, cook)).toEqual(cook);
  });
});
