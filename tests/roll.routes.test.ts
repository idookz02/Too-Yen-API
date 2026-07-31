/**
 * Roll route wiring — proves every path is registered under /api/v1 and sits
 * behind authPlugin (401 before any repository call, so no DB is needed), plus
 * that the declared response schemas keep every field the service returns.
 * Elysia normalizes responses against the schema: a field the DTO forgets is
 * silently stripped on the wire, which no service-level test can see.
 */
import { describe, expect, it } from "bun:test";
import { Elysia } from "elysia";
import type { TSchema } from "@sinclair/typebox";
import { app } from "../src/index";
import {
  QuotaResponseDTO,
  RollResponseDTO,
  TodayResponseDTO,
} from "../src/modules/roll/dto/roll.dto";

const req = (path: string, init?: RequestInit) =>
  app.handle(new Request(`http://localhost${path}`, init));

const cases: [string, RequestInit][] = [
  ["/api/v1/roll", { method: "POST" }],
  ["/api/v1/roll/today", {}],
  ["/api/v1/roll/quota", {}],
];

const card = {
  recipe_id: 10,
  recipe_name: "ต้มยำกุ้ง",
  cover_image_url: null,
  author: { user_id: 7, display_name: "Aor", tier_name: null },
  like_count: 0,
  favorite_count: 0,
  comment_count: 0,
  liked_by_me: false,
  favorited_by_me: false,
  is_owner: false,
  status: "published" as const,
  published_at: "2026-07-30T09:00:00.000Z",
};

const counters = {
  limit: 5,
  used: 1,
  rolls_remaining: 4,
  resets_at: "2026-07-31T17:00:00.000Z",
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

describe("roll routes", () => {
  for (const [path, init] of cases) {
    it(`${init.method ?? "GET"} ${path} is registered and requires a token`, async () => {
      const res = await req(path, init);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({
        error: { code: "UNAUTHENTICATED", message: "Missing Authorization Bearer token" },
      });
    });
  }
});

describe("roll response schemas", () => {
  it("POST /roll keeps the full counter block", async () => {
    const payload = {
      roll_seq: 1,
      rolled_at: "2026-07-31T04:20:00.000Z",
      recipe: card,
      quote: { quote_id: 3, text: "ลงมือเลย", author: null },
      ...counters,
    };
    expect(await through(RollResponseDTO, payload)).toEqual(payload);
  });

  it("GET /roll/today keeps null recipe/quote entries and the counters", async () => {
    const payload = {
      data: [
        {
          roll_seq: 1,
          rolled_at: "2026-07-31T04:20:00.000Z",
          recipe: card,
          quote: { quote_id: 3, text: "ลงมือเลย", author: "ไม่ปรากฏนาม" },
        },
        { roll_seq: 2, rolled_at: "2026-07-31T06:00:00.000Z", recipe: null, quote: null },
      ],
      ...counters,
      used: 2,
      rolls_remaining: 3,
    };
    expect(await through(TodayResponseDTO, payload)).toEqual(payload);
  });

  it("GET /roll/quota keeps all four counters", async () => {
    expect(await through(QuotaResponseDTO, counters)).toEqual(counters);
  });
});
