/**
 * Regenerates doc/postman/too-yen-api.postman_collection.json from the live
 * OpenAPI document the app serves at /swagger/json — so the collection can
 * never drift from the routes, and enriching a DTO (description/examples)
 * improves Postman and Swagger in one edit.
 *
 * Run: bun run postman:gen        (no DB needed — nothing is queried)
 *
 * What it produces per operation: the summary as the name, the Swagger
 * description as the request description, path variables pre-filled, optional
 * query params listed but unchecked, and a body sampled from the schema's
 * `examples`. Auth > Log in keeps a test script that saves access_token into
 * the collection variable every other request uses.
 */

type Json = Record<string, any>;

const AUTHLESS = (path: string) => path === "/healthz" || path.startsWith("/api/v1/auth/");

/**
 * Query params to tick on even though the schema calls them optional, because
 * the request is useless (or a 400) without them. Kept as an explicit list, not
 * a "has examples → enable" rule: that rule would tick `?recipe_id=10` on
 * GET /cart and silently turn the whole-cart request into a one-recipe one.
 */
const PREFILL: Record<string, string[]> = {
  // ≥1 of ingredient_ids / equipment_ids is required at runtime → 400 otherwise
  "GET /api/v1/search/match": ["ingredient_ids"],
  // legal without params, but then it is just the feed — send a keyword
  "GET /api/v1/search/recipes": ["q"],
};

// ============================ sample values ============================

const ISO = "2026-07-30T10:00:00.000Z";

/** Build a representative value for a JSON-Schema node, preferring its examples. */
function sample(schema: Json | undefined, depth = 0): unknown {
  if (!schema || depth > 6) return null;
  if (Array.isArray(schema.examples) && schema.examples.length > 0) return schema.examples[0];
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined && schema.type !== "object") return schema.default;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  if (schema.const !== undefined) return schema.const;

  const union = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(union) && union.length > 0) {
    // t.Union([X, t.Null()]) — show the real branch, never the null one.
    // t.Numeric() compiles to [string(format:numeric), number] — take the number.
    const real =
      union.find((b: Json) => b.type === "number" || b.type === "integer") ??
      union.find((b: Json) => b.type !== "null" && b.format !== "numeric") ??
      union[0];
    return sample(real, depth + 1);
  }

  switch (schema.type) {
    case "object": {
      const out: Json = {};
      for (const [k, v] of Object.entries(schema.properties ?? {})) {
        out[k] = sample(v as Json, depth + 1);
      }
      return out;
    }
    case "array":
      return [sample(schema.items, depth + 1)].filter((v) => v !== null || schema.items);
    case "integer":
    case "number":
      return schema.minimum ?? 1;
    case "boolean":
      return false;
    case "null":
      return null;
    default:
      if (schema.format === "date-time") return ISO;
      if (schema.format === "email") return "user@example.com";
      if (schema.format === "binary") return "";
      return "";
  }
}

/** Query/form values must be scalars — collapse anything richer to a CSV/JSON string. */
const scalar = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map(scalar).join(",");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};

// ============================ builders ============================

function buildUrl(path: string, params: Json[], prefill: string[] = []) {
  // /api/v1/cart/recipes/{recipeId} -> .../recipes/:recipeId
  const segments = path.split("/").filter(Boolean);
  const pathParts = segments.map((s) =>
    s.startsWith("{") && s.endsWith("}") ? `:${s.slice(1, -1)}` : s,
  );

  const query = params
    .filter((p) => p.in === "query")
    .map((p) => ({
      key: p.name,
      value: scalar(sample({ ...(p.schema ?? {}), examples: p.examples ?? p.schema?.examples })),
      description: p.description ?? undefined,
      // optional params stay visible but unchecked, so the request works as-is
      disabled: p.required !== true && !prefill.includes(p.name),
    }));

  const variable = params
    .filter((p) => p.in === "path")
    .map((p) => ({
      key: p.name,
      value: scalar(sample(p.schema) || 1),
      description: p.description ?? undefined,
    }));

  const enabled = query.filter((q) => !q.disabled);
  const raw =
    `{{base_url}}/${pathParts.join("/")}` +
    (enabled.length ? `?${enabled.map((q) => `${q.key}=${q.value}`).join("&")}` : "");

  return { raw, host: ["{{base_url}}"], path: pathParts, variable, query };
}

/** Does this schema carry an actual file upload? */
function hasFile(schema: Json | undefined, depth = 0): boolean {
  if (!schema || depth > 5) return false;
  if (schema.format === "binary") return true;
  if (schema.items && hasFile(schema.items, depth + 1)) return true;
  for (const branch of schema.anyOf ?? schema.oneOf ?? []) {
    if (hasFile(branch, depth + 1)) return true;
  }
  return Object.values(schema.properties ?? {}).some((p) => hasFile(p as Json, depth + 1));
}

function buildFormData(schema: Json) {
  const formdata = Object.entries(schema.properties ?? {}).map(([k, v]) => {
    const prop = v as Json;
    const isFile = hasFile(prop);
    return isFile
      ? { key: k, type: "file" as const, src: [], description: prop.description }
      : {
          key: k,
          type: "text" as const,
          value: scalar(sample(prop)),
          description: prop.description,
        };
  });
  return { mode: "formdata" as const, formdata };
}

function buildBody(requestBody: Json | undefined) {
  const content = requestBody?.content ?? {};
  const multipart = content["multipart/form-data"];
  // Elysia advertises every content type for a t.Object body; only the routes
  // that really take a file should come out of here as form-data.
  if (multipart && hasFile(multipart.schema)) return buildFormData(multipart.schema ?? {});

  const json = content["application/json"];
  if (json) {
    return {
      mode: "raw" as const,
      raw: JSON.stringify(sample(json.schema), null, 2),
      options: { raw: { language: "json" } },
    };
  }
  if (multipart) {
    // a form body with no file part — keep it as form-data, that is what the route parses
    return buildFormData(multipart.schema ?? {});
  }
  return undefined;
}

const LOGIN_SCRIPT = [
  "const json = pm.response.json();",
  "if (json && json.data && json.data.access_token) {",
  "  pm.collectionVariables.set('access_token', json.data.access_token);",
  "}",
];

// ============================ main ============================

const { app } = await import("../src/index");

/** The swagger plugin mounts asynchronously, so /swagger/json 404s for the
 *  first few ticks after import. Poll briefly rather than guessing a delay.
 *  The host must be at least 4 characters — Elysia slices the path out of the
 *  URL at a fixed offset, so `http://gen/...` misses every route. */
async function openapi(): Promise<Json> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const res = await app.handle(new Request("http://localhost/swagger/json"));
    if (res.status === 200) return (await res.json()) as Json;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("/swagger/json never became available");
}
const doc: Json = await openapi();

const tagOrder: string[] = (doc.tags ?? []).map((t: Json) => t.name);
const folders = new Map<string, Json[]>();

for (const [path, methods] of Object.entries<Json>(doc.paths)) {
  for (const [method, op] of Object.entries<Json>(methods)) {
    if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;

    const params: Json[] = op.parameters ?? [];
    const item: Json = {
      name: op.summary ?? `${method.toUpperCase()} ${path}`,
      request: {
        method: method.toUpperCase(),
        header: [],
        url: buildUrl(path, params, PREFILL[`${method.toUpperCase()} ${path}`]),
        ...(op.description ? { description: op.description } : {}),
        auth: AUTHLESS(path)
          ? { type: "noauth" }
          : {
              type: "bearer",
              bearer: [{ key: "token", value: "{{access_token}}", type: "string" }],
            },
      },
      response: [],
    };
    const body = buildBody(op.requestBody);
    if (body) {
      item.request.body = body;
      if (body.mode === "raw") {
        item.request.header.push({ key: "Content-Type", value: "application/json" });
      }
    }
    if (path === "/api/v1/auth/login") {
      item.event = [{ listen: "test", script: { type: "text/javascript", exec: LOGIN_SCRIPT } }];
    }

    const tag = op.tags?.[0] ?? (path === "/healthz" ? "Ops" : "Other");
    const bucket = folders.get(tag);
    if (bucket) bucket.push(item);
    else folders.set(tag, [item]);
  }
}

const tagDescription = (name: string) =>
  (doc.tags ?? []).find((t: Json) => t.name === name)?.description;

const ordered = [...folders.keys()].sort((a, b) => {
  const rank = (n: string) => (n === "Ops" ? -1 : tagOrder.indexOf(n) < 0 ? 99 : tagOrder.indexOf(n));
  return rank(a) - rank(b);
});

const collection = {
  info: {
    name: "Too-Yen API",
    description:
      "Generated from the live /swagger/json OpenAPI doc — regenerate with `bun run postman:gen` " +
      "after changing any route (doc/api/*.md stays the authoritative spec).\n\n" +
      "Run **Auth > Log in** first: it saves `access_token` into the collection variable every " +
      "other request sends as a Bearer token. Optional query parameters are listed but " +
      "unchecked, so each request works as-is.",
    schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
  },
  variable: [
    { key: "base_url", value: "http://localhost:3000", type: "string" },
    { key: "access_token", value: "", type: "string" },
  ],
  item: ordered.map((name) => {
    const description = tagDescription(name);
    return {
      name,
      ...(description ? { description } : {}),
      item: folders.get(name)!,
    };
  }),
};

const out = "doc/postman/too-yen-api.postman_collection.json";
await Bun.write(out, JSON.stringify(collection, null, 2) + "\n");
const count = ordered.reduce((n, k) => n + folders.get(k)!.length, 0);
console.log(`${out} — ${ordered.length} folders, ${count} requests`);
console.log(ordered.map((n) => `  ${n} (${folders.get(n)!.length})`).join("\n"));

export {}; // top-level await requires module context under tsc
