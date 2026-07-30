/**
 * Cart route wiring — proves every path is registered under /api/v1 and sits
 * behind authPlugin. A missing route answers 404; a registered one rejects the
 * missing Bearer token with 401 before any repository call, so no DB is needed.
 */
import { describe, expect, it } from "bun:test";
import { app } from "../src/index";

const req = (path: string, init?: RequestInit) =>
  app.handle(new Request(`http://localhost${path}`, init));

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const cases: [string, RequestInit][] = [
  ["/api/v1/cart", {}],
  ["/api/v1/cart/summary", {}],
  ["/api/v1/cart/missing", json({ recipe_ids: [10], ingredient_ids: [1] })],
  ["/api/v1/cart/items", json({ items: [{ recipe_id: 10, ingredient_ids: [1] }] })],
  ["/api/v1/cart/recipes/10", { method: "DELETE" }],
  ["/api/v1/cart/recipes/10/items/1", { method: "DELETE" }],
];

describe("cart routes", () => {
  for (const [path, init] of cases) {
    it(`${init.method ?? "GET"} ${path} is registered and requires a token`, async () => {
      const res = await req(path, init);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({
        error: { code: "UNAUTHENTICATED", message: "Missing Authorization Bearer token" },
      });
    });
  }

  it("GET /api/v1/cart/ (trailing slash) resolves too", async () => {
    expect((await req("/api/v1/cart/")).status).toBe(401);
  });

  // Elysia validates the body before the auth resolver runs, so an anonymous
  // POST with a bad body is a 400 rather than a 401. No data leaks either way.
  it("rejects a malformed body on POST /cart/missing", async () => {
    const res = await req("/api/v1/cart/missing", json({ recipe_ids: [] }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });
});
