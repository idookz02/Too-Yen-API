/**
 * Smoke test (Step 9) — drives EVERY endpoint per the specs against the real
 * database + storage, in-process via app.handle (no port). Prerequisites:
 * a full .env and `bun run db:seed` (masters + demo admin must exist).
 *
 * Run: bun run smoke
 * Creates one throwaway user per run (users have no delete endpoint — the row
 * remains); recipes/media/comments created here are cleaned up at the end.
 */
process.env.RATE_LIMIT_AUTH_MAX ??= "1000"; // don't trip the auth limiter

const sharp = (await import("sharp")).default;
const { app } = await import("../src/index");

const TS = Date.now();
const SMOKE_USER = {
  email: `smoke-${TS}@test.local`,
  username: `smoke_${TS}`,
  password: "Smoke1234!",
  display_name: "Smoke Tester",
};
const ADMIN = {
  username: process.env.SMOKE_ADMIN_USERNAME ?? "admin",
  password: process.env.SMOKE_ADMIN_PASSWORD ?? "Admin1234!",
};

let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, extra?: unknown) => {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    console.error(`  ❌ ${name}`, extra !== undefined ? JSON.stringify(extra) : "");
  }
};
const section = (name: string) => console.log(`\n=== ${name} ===`);

type Init = { method?: string; json?: unknown; form?: FormData; token?: string };
async function api(path: string, init: Init = {}) {
  const headers: Record<string, string> = {};
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  let body: string | FormData | undefined;
  if (init.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.json);
  } else if (init.form) {
    body = init.form;
  }
  const res = await app.handle(
    new Request(`http://smoke/api/v1${path}`, { method: init.method ?? "GET", headers, body }),
  );
  let data: unknown = null;
  const text = await res.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  // deliberately loose — a smoke script asserts shapes at runtime, not compile time
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, data: data as any };
}

const pngFile = async (name: string) =>
  new File(
    [new Uint8Array(await sharp({ create: { width: 900, height: 700, channels: 3, background: { r: 40, g: 120, b: 200 } } }).png().toBuffer())],
    name,
    { type: "image/png" },
  );

// ============================== flow ==============================

section("ops");
{
  const hz = await app.handle(new Request("http://smoke/healthz"));
  ok("GET /healthz -> 200", hz.status === 200);
  const sw = await app.handle(new Request("http://smoke/swagger"));
  ok("GET /swagger -> 200 (all modules visible)", sw.status === 200);
}

section("auth");
let token = "";
let adminToken = "";
{
  const form = new FormData();
  for (const [k, v] of Object.entries(SMOKE_USER)) form.append(k, v);
  const signup = await api("/auth/signup", { method: "POST", form });
  ok("signup -> 201 + token + Rookie tier", signup.status === 201 && !!signup.data.access_token && signup.data.user.tier?.name === "Rookie", signup.data);
  token = signup.data.access_token;

  const dupForm = new FormData();
  for (const [k, v] of Object.entries(SMOKE_USER)) dupForm.append(k, v);
  const dup = await api("/auth/signup", { method: "POST", form: dupForm });
  ok("duplicate signup -> 409 DUPLICATE_ACCOUNT", dup.status === 409 && dup.data.error.code === "DUPLICATE_ACCOUNT");

  const login = await api("/auth/login", { method: "POST", json: { username: SMOKE_USER.username, password: SMOKE_USER.password } });
  ok("login -> 200", login.status === 200 && !!login.data.access_token);

  const bad = await api("/auth/login", { method: "POST", json: { username: SMOKE_USER.username, password: "wrong-pass-1" } });
  ok("wrong password -> 401 INVALID_CREDENTIALS", bad.status === 401 && bad.data.error.code === "INVALID_CREDENTIALS");

  const check = await api("/auth/forgot-password/check", { method: "POST", json: { identifier: SMOKE_USER.email } });
  ok("forgot check (email) -> 200 reset_token", check.status === 200 && !!check.data.reset_token);

  const byUsername = await api("/auth/forgot-password/check", { method: "POST", json: { identifier: SMOKE_USER.username } });
  ok("forgot check (username only) -> 404 (2026-07-10 hardening)", byUsername.status === 404);

  const newPw = "Smoke5678!";
  const reset = await api("/auth/forgot-password/reset", { method: "POST", json: { reset_token: check.data.reset_token, new_password: newPw, confirm_password: newPw } });
  ok("reset -> 204", reset.status === 204);

  const relogin = await api("/auth/login", { method: "POST", json: { username: SMOKE_USER.username, password: newPw } });
  ok("login with the new password -> 200", relogin.status === 200);
  token = relogin.data.access_token;

  const adminLogin = await api("/auth/login", { method: "POST", json: ADMIN });
  ok("admin login -> 200 (seeded)", adminLogin.status === 200, adminLogin.data);
  adminToken = adminLogin.data.access_token ?? "";
}

section("masters (public dropdowns)");
const masterIds: Record<string, number> = {};
{
  for (const type of ["skill-levels", "cooking-methods", "categories", "equipment"]) {
    const res = await api(`/master/${type}`, { token });
    ok(`GET /master/${type} -> 200 with data (seeded)`, res.status === 200 && res.data.data.length > 0);
    masterIds[type] = res.data.data[0]?.id;
  }
}

section("recipes");
let recipeId = 0;
let ingredientId = 0;
let equipmentId = 0;
{
  const recipeData = {
    recipe_name: `Smoke Curry ${TS}`,
    description: "Smoke-test recipe",
    cook_time_minutes: 15,
    skill_level_id: masterIds["skill-levels"],
    cooking_method_ids: [masterIds["cooking-methods"]],
    category_id: masterIds["categories"],
    // equipment by id (dropdown) + a new one by name (find-or-created into master)
    equipment: [{ equipment_id: masterIds["equipment"] }, { name: `Smoke Gadget ${TS}` }],
    ingredients: [{ name: `Smoke Ingredient ${TS}`, amount: 2, unit_name: "cup" }],
    steps: [{ step_number: 1, instruction: "Stir everything." }],
  };
  const createForm = new FormData();
  createForm.append("data", JSON.stringify(recipeData));
  const create = await api("/recipes", { method: "POST", token, form: createForm });
  ok("create draft -> 201", create.status === 201 && create.data.status === "draft", create.data);
  ok("equipment id + new name both attached (2 rows)", create.data.equipment?.length === 2, create.data.equipment);
  recipeId = create.data.recipe_id;
  ingredientId = create.data.ingredients?.[0]?.ingredient_id ?? 0;
  equipmentId = create.data.equipment?.find((e: { name: string }) => e.name.includes("Gadget"))?.id ?? 0;

  const early = await api(`/recipes/${recipeId}/publish`, { method: "POST", token });
  ok("publish without cover -> 400 INCOMPLETE_RECIPE [cover_image]", early.status === 400 && early.data.error.code === "INCOMPLETE_RECIPE" && early.data.error.details?.includes("cover_image"));

  const mediaForm = new FormData();
  mediaForm.append("file", await pngFile("cover.png"));
  mediaForm.append("type", "image");
  mediaForm.append("is_cover", "true");
  const media = await api(`/recipes/${recipeId}/media`, { method: "POST", token, form: mediaForm });
  ok("upload cover -> 201 (compressed to .webp)", media.status === 201 && media.data.url?.includes(".webp"), media.data);

  const publish = await api(`/recipes/${recipeId}/publish`, { method: "POST", token });
  ok("publish -> 200 published", publish.status === 200 && publish.data.status === "published");

  const feed = await api("/recipes?sort=newest", { token });
  ok("feed contains the new recipe", feed.status === 200 && feed.data.data.some((c: { recipe_id: number }) => c.recipe_id === recipeId));

  // the count-based sorts order by the same aliased subqueries the card projection selects
  for (const sort of ["most_liked", "most_favorited"] as const) {
    const sorted = await api(`/recipes?sort=${sort}`, { token });
    ok(`feed sort=${sort} -> 200`, sorted.status === 200 && Array.isArray(sorted.data.data), sorted.data);
  }

  const detail = await api(`/recipes/${recipeId}`, { token });
  ok("detail -> 200 with ingredients/steps/media", detail.status === 200 && detail.data.ingredients.length === 1 && detail.data.media.length === 1);
  const unitId = detail.data.ingredients?.[0]?.unit?.id ?? 0;

  // ingredient by id (dropdown pick) — reuses the master row, no new ingredient created
  const byIdForm = new FormData();
  byIdForm.append(
    "data",
    JSON.stringify({
      // only send unit_id when we actually captured one (0 would fail minimum:1)
      ingredients: [{ ingredient_id: ingredientId, amount: 3, ...(unitId > 0 && { unit_id: unitId }) }],
    }),
  );
  const byId = await api(`/recipes/${recipeId}`, { method: "PATCH", token, form: byIdForm });
  ok(
    "ingredient by ingredient_id (dropdown) -> 200, same master id reused",
    byId.status === 200 && byId.data.ingredients?.[0]?.ingredient_id === ingredientId,
    byId.data,
  );

  // a not-found ingredient_id is rejected before any write
  const badIdForm = new FormData();
  badIdForm.append("data", JSON.stringify({ ingredients: [{ ingredient_id: 999999999 }] }));
  const badId = await api(`/recipes/${recipeId}`, { method: "PATCH", token, form: badIdForm });
  ok(
    "not-found ingredient_id -> 400 VALIDATION_ERROR",
    badId.status === 400 && badId.data.error?.code === "VALIDATION_ERROR",
    badId.data,
  );

  // equipment by id (dropdown) reuses the master row; a not-found id is rejected
  const eqByIdForm = new FormData();
  eqByIdForm.append("data", JSON.stringify({ equipment: [{ equipment_id: equipmentId }] }));
  const eqById = await api(`/recipes/${recipeId}`, { method: "PATCH", token, form: eqByIdForm });
  ok(
    "equipment by equipment_id (dropdown) -> 200, same master id reused",
    eqById.status === 200 && eqById.data.equipment?.[0]?.id === equipmentId,
    eqById.data,
  );

  const badEqForm = new FormData();
  badEqForm.append("data", JSON.stringify({ equipment: [{ equipment_id: 999999999 }] }));
  const badEq = await api(`/recipes/${recipeId}`, { method: "PATCH", token, form: badEqForm });
  ok(
    "not-found equipment_id -> 400 VALIDATION_ERROR",
    badEq.status === 400 && badEq.data.error?.code === "VALIDATION_ERROR",
    badEq.data,
  );

  const patchForm = new FormData();
  patchForm.append("data", JSON.stringify({ description: "Updated by smoke" }));
  const patch = await api(`/recipes/${recipeId}`, { method: "PATCH", token, form: patchForm });
  ok("patch (multipart data) -> 200", patch.status === 200 && patch.data.description === "Updated by smoke");

  const jsonAttempt = await api(`/recipes/${recipeId}`, { method: "PATCH", token, json: { description: "old way" } });
  ok("old JSON body -> 400 with a helpful message", jsonAttempt.status === 400 && String(jsonAttempt.data.error?.message ?? "").includes("multipart"));

  const stepForm = new FormData();
  stepForm.append("file", await pngFile("step.png"));
  const stepImg = await api(`/recipes/${recipeId}/steps/1/image`, { method: "PUT", token, form: stepForm });
  ok("step image -> 200", stepImg.status === 200 && !!stepImg.data.image_url);
}

section("recipes — single-shot create (multipart + publish)");
{
  const oneShotForm = new FormData();
  oneShotForm.append(
    "data",
    JSON.stringify({
      recipe_name: `Smoke OneShot ${TS}`,
      description: "Created + published in one request",
      cook_time_minutes: 5,
      skill_level_id: masterIds["skill-levels"],
      cooking_method_ids: [masterIds["cooking-methods"]],
      category_id: masterIds["categories"],
      equipment: [{ equipment_id: masterIds["equipment"] }],
      ingredients: [{ name: `Smoke Ingredient ${TS}` }],
      steps: [{ step_number: 1, instruction: "Mix.", image_field: "step1" }],
    }),
  );
  oneShotForm.append("cover", await pngFile("oneshot-cover.png"));
  oneShotForm.append("step1", await pngFile("oneshot-step.png"));
  oneShotForm.append("publish", "true");
  const oneShot = await api("/recipes", { method: "POST", token, form: oneShotForm });
  ok(
    "create + cover + step image + publish in ONE request -> 201 published",
    oneShot.status === 201 && oneShot.data.status === "published" && oneShot.data.steps?.[0]?.image_url,
    oneShot.data,
  );
  if (oneShot.data?.recipe_id) {
    const cleanup = await api(`/recipes/${oneShot.data.recipe_id}`, { method: "DELETE", token });
    ok("one-shot recipe cleaned up -> 204", cleanup.status === 204);
  }

  // all-or-nothing: publish without a cover must not leave a recipe behind
  const before = await api("/users/me/drafts", { token });
  const failForm = new FormData();
  failForm.append("data", JSON.stringify({ recipe_name: `Smoke Fail ${TS}` }));
  failForm.append("publish", "true");
  const failed = await api("/recipes", { method: "POST", token, form: failForm });
  const after = await api("/users/me/drafts", { token });
  ok(
    "publish-incomplete one-shot -> 400 INCOMPLETE_RECIPE and NO recipe left behind",
    failed.status === 400 && failed.data.error.code === "INCOMPLETE_RECIPE" && after.data.pagination.total === before.data.pagination.total,
  );
}

section("search");
{
  const byName = await api(`/search/recipes?q=${encodeURIComponent(`Smoke Curry ${TS}`)}`, { token });
  ok("keyword search finds it (relevance default)", byName.status === 200 && byName.data.data.some((c: { recipe_id: number }) => c.recipe_id === recipeId));

  const byIngredient = await api(`/search/recipes?q=${encodeURIComponent(`Smoke Ingredient ${TS}`)}`, { token });
  ok("keyword matches the ingredient name (expanded q)", byIngredient.status === 200 && byIngredient.data.data.some((c: { recipe_id: number }) => c.recipe_id === recipeId));

  const match = await api(`/search/match?ingredient_ids=${ingredientId}`, { token });
  const matched = match.data.data?.find((c: { recipe_id: number }) => c.recipe_id === recipeId);
  ok("pantry match -> 100% on the single-ingredient recipe", match.status === 200 && matched?.ingredient_match?.pct === 100, matched);

  const recent = await api("/search/recent", { token });
  ok("recent searches recorded", recent.status === 200 && recent.data.keywords.length >= 1);

  const delRecent = await api(`/search/recent/${encodeURIComponent(`Smoke Curry ${TS}`)}`, { method: "DELETE", token });
  ok("delete recent -> 204", delRecent.status === 204);

  const auto = await api(`/ingredients?q=${encodeURIComponent("Smoke Ingredient")}`, { token });
  ok("ingredient autocomplete -> 200", auto.status === 200 && auto.data.data.length >= 1);
  const units = await api("/units?q=cu", { token });
  ok("unit autocomplete -> 200", units.status === 200);
}

section("cart (ADR-015)");
{
  // a second published recipe sharing one ingredient with the first, so the
  // summary has something to group: same ingredient + same unit must sum.
  const data2 = {
    recipe_name: `Smoke Cart Dish ${TS}`,
    description: "Second recipe, shares an ingredient with the first",
    cook_time_minutes: 10,
    skill_level_id: masterIds["skill-levels"],
    cooking_method_ids: [masterIds["cooking-methods"]],
    category_id: masterIds["categories"],
    equipment: [{ equipment_id: masterIds["equipment"] }],
    ingredients: [
      { name: `Smoke Ingredient ${TS}`, amount: 3, unit_name: "cup" }, // same master row + unit
      { name: `Smoke Extra ${TS}` }, // no amount at all
    ],
    steps: [{ step_number: 1, instruction: "Combine." }],
  };
  const form2 = new FormData();
  form2.append("data", JSON.stringify(data2));
  form2.append("cover", await pngFile("cover2.png"));
  const create2 = await api("/recipes", { method: "POST", token, form: form2 });
  const recipe2Id: number = create2.data.recipe_id;
  ok("second recipe created -> 201", create2.status === 201, create2.data);
  const extraId: number =
    create2.data.ingredients?.find((i: { name: string }) => i.name.includes("Extra"))
      ?.ingredient_id ?? 0;
  const pub2 = await api(`/recipes/${recipe2Id}/publish`, { method: "POST", token });
  ok("second recipe published -> 200", pub2.status === 200);

  // ---- 1. diff ----
  const missAll = await api("/cart/missing", {
    method: "POST",
    token,
    json: { recipe_ids: [recipeId, recipe2Id], ingredient_ids: [] },
  });
  ok("missing with an empty pantry -> everything is missing", missAll.status === 200 && missAll.data.data.length === 2 && missAll.data.data[0].missing_count === missAll.data.data[0].total_count, missAll.data);
  ok("missing keeps the caller's recipe order", missAll.data.data?.[0]?.recipe_id === recipeId && missAll.data.data?.[1]?.recipe_id === recipe2Id);
  // read the first recipe's amount rather than assuming it — earlier sections edit that recipe
  const baseAmount: number = missAll.data.data?.[0]?.missing?.[0]?.amount;
  ok("missing carries the recipe's live amount/unit", typeof baseAmount === "number" && missAll.data.data[0].missing[0].unit_name === "cup", missAll.data.data?.[0]?.missing);

  const missHave = await api("/cart/missing", {
    method: "POST",
    token,
    json: { recipe_ids: [recipeId, recipe2Id], ingredient_ids: [ingredientId] },
  });
  const r1 = missHave.data.data?.find((d: { recipe_id: number }) => d.recipe_id === recipeId);
  const r2 = missHave.data.data?.find((d: { recipe_id: number }) => d.recipe_id === recipe2Id);
  ok("an ingredient I have drops out of missing", r1?.missing_count === 0 && r1?.have_count === 1, r1);
  ok("the other recipe still needs its remaining one", r2?.missing_count === 1 && r2?.missing?.[0]?.ingredient_id === extraId, r2);
  ok("an unpublished/unknown recipe id is omitted, not an error", (await api("/cart/missing", { method: "POST", token, json: { recipe_ids: [recipeId, 999999999], ingredient_ids: [] } })).data.data.length === 1);

  // ---- 2. add ----
  const add = await api("/cart/items", {
    method: "POST",
    token,
    json: {
      items: [
        { recipe_id: recipeId, ingredient_ids: [ingredientId] },
        { recipe_id: recipe2Id, ingredient_ids: [ingredientId, extraId] },
      ],
    },
  });
  ok("add missing per recipe -> 3 rows", add.status === 200 && add.data.added === 3 && add.data.total_items === 3, add.data);

  const addAgain = await api("/cart/items", {
    method: "POST",
    token,
    json: { items: [{ recipe_id: recipeId, ingredient_ids: [ingredientId] }] },
  });
  ok("re-adding is idempotent (skipped, not an error)", addAgain.status === 200 && addAgain.data.added === 0 && addAgain.data.skipped === 1, addAgain.data);

  const bad = await api("/cart/items", {
    method: "POST",
    token,
    json: { items: [{ recipe_id: recipeId, ingredient_ids: [extraId] }] },
  });
  ok("an ingredient outside the recipe -> 400 VALIDATION_ERROR", bad.status === 400 && bad.data.error.code === "VALIDATION_ERROR", bad.data);

  const inCart = await api("/cart/missing", { method: "POST", token, json: { recipe_ids: [recipeId], ingredient_ids: [] } });
  ok("missing now reports in_cart", inCart.data.data?.[0]?.missing?.[0]?.in_cart === true);

  // ---- 3. read grouped ----
  const cart = await api("/cart", { token });
  ok("cart is grouped by recipe", cart.status === 200 && cart.data.total_items === 3 && cart.data.data.length === 2, cart.data);
  const g1 = cart.data.data?.find((g: { recipe_id: number }) => g.recipe_id === recipeId);
  ok("quantities are joined live from the recipe", g1?.items?.[0]?.amount === baseAmount && g1?.items?.[0]?.unit_name === "cup", g1);
  const one = await api(`/cart?recipe_id=${recipe2Id}`, { token });
  ok("?recipe_id narrows to one group", one.data.data.length === 1 && one.data.data[0].item_count === 2);

  // ---- 4. summary ----
  const sum = await api("/cart/summary", { token });
  const shared = sum.data.data?.find((d: { ingredient_id: number }) => d.ingredient_id === ingredientId);
  ok(`summary sums ${baseAmount} cup + 3 cup across recipes`, sum.status === 200 && shared?.recipe_count === 2 && shared?.quantities?.length === 1 && shared.quantities[0].amount === baseAmount + 3 && shared.quantities[0].unit_name === "cup", shared);
  const extra = sum.data.data?.find((d: { ingredient_id: number }) => d.ingredient_id === extraId);
  ok("an ingredient with no amount gets a null quantity entry", extra?.quantities?.length === 1 && extra.quantities[0].amount === null, extra);

  // ---- live join + orphan: drop the shared ingredient from recipe 2 ----
  const editForm = new FormData();
  editForm.append("data", JSON.stringify({ ingredients: [{ name: `Smoke Extra ${TS}` }] }));
  const edit = await api(`/recipes/${recipe2Id}`, { method: "PATCH", token, form: editForm });
  ok("recipe 2 edited to drop the shared ingredient -> 200", edit.status === 200, edit.data);

  const afterEdit = await api(`/cart?recipe_id=${recipe2Id}`, { token });
  const orphan = afterEdit.data.data?.[0]?.items?.find((i: { ingredient_id: number }) => i.ingredient_id === ingredientId);
  ok("the orphaned row stays in the cart with a null amount", orphan !== undefined && orphan.amount === null && orphan.unit_name === null, afterEdit.data);

  const sum2 = await api("/cart/summary", { token });
  const shared2 = sum2.data.data?.find((d: { ingredient_id: number }) => d.ingredient_id === ingredientId);
  ok("summary drops the orphan out of the cup sum, keeps it as null", shared2?.quantities?.length === 2 && shared2.quantities.some((q: { amount: number | null }) => q.amount === baseAmount) && shared2.quantities.some((q: { amount: number | null }) => q.amount === null), shared2);

  // ---- 5. delete ----
  const delItem = await api(`/cart/recipes/${recipeId}/items/${ingredientId}`, { method: "DELETE", token });
  ok("delete one item -> 204", delItem.status === 204);
  ok("deleting it again is idempotent -> 204", (await api(`/cart/recipes/${recipeId}/items/${ingredientId}`, { method: "DELETE", token })).status === 204);
  const delGroup = await api(`/cart/recipes/${recipe2Id}`, { method: "DELETE", token });
  ok("clear a recipe group -> 204", delGroup.status === 204);
  ok("cart is empty again", (await api("/cart", { token })).data.total_items === 0);

  const del2 = await api(`/recipes/${recipe2Id}`, { method: "DELETE", token });
  ok("second recipe cleaned up -> 204", del2.status === 204);
}

section("engagement");
{
  const like1 = await api(`/recipes/${recipeId}/like`, { method: "PUT", token });
  ok("like -> 200 liked", like1.status === 200 && like1.data.liked === true && like1.data.like_count === 1);
  const like2 = await api(`/recipes/${recipeId}/like`, { method: "PUT", token });
  ok("double like idempotent (count stays 1)", like2.data.like_count === 1);

  const fav = await api(`/recipes/${recipeId}/favorite`, { method: "PUT", token });
  ok("favorite -> 200", fav.status === 200 && fav.data.favorited === true);

  const cForm = new FormData();
  cForm.append("comment_text", "Smoke comment");
  const created = await api(`/recipes/${recipeId}/comments`, { method: "POST", token, form: cForm });
  ok("comment -> 201", created.status === 201 && created.data.is_mine === true);

  const edited = await api(`/comments/${created.data.comment_id}`, { method: "PATCH", token, form: (() => { const f = new FormData(); f.append("comment_text", "Edited smoke comment"); return f; })() });
  ok("edit comment -> 200 with updated_at", edited.status === 200 && edited.data.updated_at !== null);

  const del = await api(`/comments/${created.data.comment_id}`, { method: "DELETE", token });
  ok("soft delete comment -> 204", del.status === 204);
  const list = await api(`/recipes/${recipeId}/comments`, { token });
  ok("deleted comment hidden from the list", list.status === 200 && !list.data.data.some((c: { comment_id: number }) => c.comment_id === created.data.comment_id));
}

section("recommended feed (ADR-013)");
{
  const whoami = await api("/users/me", { token });
  const userId = Number(whoami.data.user_id);

  // Build a real history first: without likes/favorites on OTHER users' posts the
  // profile is empty, affinity is 0 everywhere, and both the exclusion check and
  // the breakdown below would only ever show the degenerate case.
  type FeedCard = { recipe_id: number; author: { user_id: number } };
  const others = await api("/recipes?sort=newest&limit=20", { token });
  const foreign: FeedCard[] = (others.data.data ?? []).filter(
    (c: FeedCard) => c.author.user_id !== userId,
  );
  ok("seeded feed has other users' posts to learn from", foreign.length > 0);
  const favoritedForeignId = foreign[0]?.recipe_id;
  if (favoritedForeignId) {
    await api(`/recipes/${favoritedForeignId}/favorite`, { method: "PUT", token });
  }
  for (const c of foreign.slice(1, 4)) {
    await api(`/recipes/${c.recipe_id}/like`, { method: "PUT", token });
  }

  const rec = await api("/recipes?sort=recommended", { token });
  ok(
    "recommended -> 200 in the standard envelope",
    rec.status === 200 && Array.isArray(rec.data.data) && typeof rec.data.pagination?.total === "number",
    rec.data,
  );
  ok(
    "recommended hides the caller's own post",
    !rec.data.data.some((c: { recipe_id: number }) => c.recipe_id === recipeId),
  );
  ok(
    "recommended hides another user's recipe the caller favorited",
    favoritedForeignId != null &&
      !rec.data.data.some((c: { recipe_id: number }) => c.recipe_id === favoritedForeignId),
  );
  ok(
    "a liked recipe still appears (like != saved)",
    foreign.length < 2 ||
      rec.data.data.some((c: { recipe_id: number }) => c.recipe_id === foreign[1]!.recipe_id),
  );

  // The score is composed in SQL, so this breakdown is the only place the
  // weighting can actually be eyeballed — print it, don't just assert the order.
  const { recipesService } = await import("../src/modules/recipes/services/recipes.service");
  const { recipesRepository } = await import("../src/modules/recipes/repositories/recipes.repository");
  const profile = await recipesService.buildAffinityProfile(userId);
  const rows = await recipesRepository.listRecommendedCards(profile, { limit: 20, offset: 0 }, userId);
  console.log(
    `  profile: ${profile.ingredients.length} ingredients (total ${profile.ingredientTotal.toFixed(2)}), ` +
      `${profile.cookingMethods.length} methods, ${profile.categories.length} categories`,
  );
  for (const r of rows) {
    console.log(
      `    #${r.recipeId} score=${r.score.toFixed(4)}  affinity=${r.affinity.toFixed(4)}  ` +
        `freshness=${r.freshness.toFixed(4)}  engagement=${r.engagement.toFixed(4)}`,
    );
  }
  // ADR-013 open question: if affinity tops out near zero, freshness is really
  // doing the ranking and the 0.6 weight is decorative — this is the number that
  // decides whether the weights need revisiting.
  const maxAffinity = rows.reduce((m, r) => Math.max(m, r.affinity), 0);
  console.log(`  observed max affinity = ${maxAffinity.toFixed(4)} (weight is ${0.6})`);
  ok("every score is finite (no NULL published_at poisoning the sum)", rows.every((r) => Number.isFinite(r.score)));
  ok("rows come back in descending score order", rows.every((r, i) => i === 0 || rows[i - 1]!.score >= r.score));
  ok("affinity is non-zero for a user with a history", maxAffinity > 0);

  const p2 = await api("/recipes?sort=recommended&page=2&limit=1", { token });
  ok(
    "page 2 does not repeat page 1 (total ordering)",
    p2.status === 200 &&
      (rec.data.data.length < 2 ||
        p2.data.data.every((c: { recipe_id: number }) => c.recipe_id !== rec.data.data[0].recipe_id)),
  );

  // leave the seeded recipes as they were found (they belong to other users)
  if (favoritedForeignId) {
    await api(`/recipes/${favoritedForeignId}/favorite`, { method: "DELETE", token });
  }
  for (const c of foreign.slice(1, 4)) {
    await api(`/recipes/${c.recipe_id}/like`, { method: "DELETE", token });
  }
}

section("cook mode + completion points (ADR-014)");
{
  const { db } = await import("../src/db");
  const { sql } = await import("drizzle-orm");
  const whoami = await api("/users/me", { token });
  const cookId = Number(whoami.data.user_id);

  // tier_points of another user is not exposed by any endpoint, and there is no
  // reset route — both assertions below need the DB directly.
  const pointsOf = async (userId: number): Promise<number> => {
    const rows = (await db.execute(
      sql`select tier_points from users where user_id = ${userId}`,
    )) as unknown as { tier_points: number }[];
    return Number(rows[0]?.tier_points ?? 0);
  };

  // find someone else's published recipe that actually has steps
  const list = await api("/recipes?sort=newest&limit=20", { token });
  type FeedCard = { recipe_id: number; author: { user_id: number } };
  let target: { recipeId: number; authorId: number; steps: number[] } | null = null;
  for (const card of (list.data.data ?? []) as FeedCard[]) {
    if (card.author.user_id === cookId) continue;
    const cook = await api(`/recipes/${card.recipe_id}/cook`, { token });
    const steps: number[] = (cook.data.steps ?? []).map((s: { step_number: number }) => s.step_number);
    if (cook.status === 200 && steps.length >= 2) {
      target = { recipeId: card.recipe_id, authorId: card.author.user_id, steps };
      ok("cook mode -> 200 with steps, ingredients and zeroed progress",
        Array.isArray(cook.data.ingredients) &&
          cook.data.progress.steps_viewed === 0 &&
          cook.data.progress.total_steps === steps.length &&
          cook.data.progress.resume_step_number === steps[0],
        cook.data.progress);
      break;
    }
  }
  ok("found another user's published recipe with >= 2 steps", target !== null);

  if (target) {
    const { recipeId: cookRecipeId, authorId, steps } = target;
    const cookBefore = await pointsOf(cookId);
    const authorBefore = await pointsOf(authorId);

    const skipped = await api(`/recipes/${cookRecipeId}/cook/steps/${steps[steps.length - 1]}`, {
      method: "PUT",
      token,
    });
    ok("jumping to the last step -> 400 STEP_SKIPPED",
      skipped.status === 400 && skipped.data.error?.code === "STEP_SKIPPED", skipped.data);

    const early = await api(`/recipes/${cookRecipeId}/cook/complete`, { method: "POST", token });
    ok("confirming before viewing every step -> 400 STEPS_INCOMPLETE",
      early.status === 400 && early.data.error?.code === "STEPS_INCOMPLETE", early.data);

    // one step in, the session shows up in the resume list (re-marking it below
    // is idempotent, so walking on from here is unaffected)
    const first = await api(`/recipes/${cookRecipeId}/cook/steps/${steps[0]}`, {
      method: "PUT",
      token,
    });
    if (first.status !== 200) ok(`mark step ${steps[0]} -> 200`, false, first.data);
    const open = await api("/users/me/cook-sessions", { token });
    const session = open.data.data?.find(
      (s: { recipe_id: number }) => s.recipe_id === cookRecipeId,
    );
    ok("unfinished session is listed with its resume point and the author's avatar",
      open.status === 200 && session?.progress.steps_viewed === 1 &&
        session.progress.resume_step_number === steps[1] &&
        session.progress.total_steps === steps.length &&
        "profile_picture_url" in session.author,
      session?.progress);

    for (const n of steps) {
      const marked = await api(`/recipes/${cookRecipeId}/cook/steps/${n}`, { method: "PUT", token });
      if (marked.status !== 200) ok(`mark step ${n} -> 200`, false, marked.data);
    }
    const walked = await api(`/recipes/${cookRecipeId}/cook`, { token });
    ok("progress reaches every step and resume_step_number clears",
      walked.data.progress.steps_viewed === steps.length &&
        walked.data.progress.resume_step_number === null, walked.data.progress);

    const done = await api(`/recipes/${cookRecipeId}/cook/complete`, { method: "POST", token });
    ok("complete -> 200 with points_awarded 30",
      done.status === 200 && done.data.points_awarded === 30 && done.data.progress.completed_at,
      done.data);

    const afterDone = await api("/users/me/cook-sessions", { token });
    ok("a confirmed session leaves the resume list",
      afterDone.status === 200 &&
        !afterDone.data.data.some((s: { recipe_id: number }) => s.recipe_id === cookRecipeId),
      afterDone.data.pagination);

    const cookAfter = await pointsOf(cookId);
    const authorAfter = await pointsOf(authorId);
    console.log(`  cook ${cookBefore} -> ${cookAfter}, author ${authorBefore} -> ${authorAfter}`);
    ok("the cook earned exactly 30 tier points", cookAfter === cookBefore + 30, { cookBefore, cookAfter });
    ok("the author earned exactly 30 tier points", authorAfter === authorBefore + 30, { authorBefore, authorAfter });
    ok("the response reports the cook's new tier_points", done.data.tier.tier_points === cookAfter, done.data.tier);

    const again = await api(`/recipes/${cookRecipeId}/cook/complete`, { method: "POST", token });
    ok("confirming twice -> 200 no-op, 0 points",
      again.status === 200 && again.data.points_awarded === 0 &&
        (await pointsOf(cookId)) === cookAfter, again.data);

    // deleting the row must take its 30+30 with it — this is the state-based
    // invariant ADR-012 exists to protect, and the cook side is what 010 missed
    await db.execute(
      sql`delete from recipe_cook_progress where recipe_id = ${cookRecipeId} and user_id = ${cookId}`,
    );
    const cookReverted = await pointsOf(cookId);
    const authorReverted = await pointsOf(authorId);
    ok("deleting the completion reverts the cook's points", cookReverted === cookBefore, { cookBefore, cookReverted });
    ok("deleting the completion reverts the author's points", authorReverted === authorBefore, { authorBefore, authorReverted });
  }
}

section("daily roll (ADR-016)");
{
  const { nextResetAt } = await import("../src/shared/utils/app-date");

  // how big is the pool? the no-repeat rule can only be asserted when there
  // are at least as many published recipes as there are daily slots.
  const feed = await api("/recipes?page=1&limit=1", { token });
  const publishedTotal: number = feed.data?.pagination?.total ?? 0;

  const quota0 = await api("/roll/quota", { token });
  ok(
    "a fresh user starts with 5 rolls",
    quota0.status === 200 && quota0.data.limit === 5 && quota0.data.used === 0 && quota0.data.rolls_remaining === 5,
    quota0.data,
  );
  ok(
    "resets_at is the next Asia/Bangkok midnight",
    quota0.data?.resets_at === nextResetAt().toISOString(),
    { got: quota0.data?.resets_at, want: nextResetAt().toISOString() },
  );

  const drawn: number[] = [];
  for (let i = 1; i <= 5; i++) {
    const res = await api("/roll", { method: "POST", token });
    const body = res.data;
    if (i === 1) {
      ok(
        "first roll -> 200 with a published card + the counter block",
        res.status === 200 &&
          body.roll_seq === 1 &&
          body.recipe?.status === "published" &&
          typeof body.recipe?.recipe_id === "number" &&
          body.limit === 5 &&
          body.used === 1 &&
          body.rolls_remaining === 4,
        body,
      );
      // quote is nullable by design (no active quote → the draw still happens)
      ok(
        "the quote is an object with an author field, or null",
        body.quote === null || (typeof body.quote?.text === "string" && "author" in body.quote),
        body.quote,
      );
    }
    if (res.status === 200) drawn.push(body.recipe.recipe_id);
    if (i === 5) {
      ok(
        "the fifth roll empties the quota",
        res.status === 200 && body.roll_seq === 5 && body.rolls_remaining === 0,
        body,
      );
    }
  }
  ok("five rolls were spent", drawn.length === 5, drawn);

  if (publishedTotal >= 5) {
    ok(
      "no recipe repeats within the same day",
      new Set(drawn).size === drawn.length,
      { drawn, publishedTotal },
    );
  } else {
    // fewer recipes than slots: the draw falls back to the full pool instead
    // of failing, so repeats are the correct behaviour here.
    ok(`pool smaller than the quota (${publishedTotal} published) — repeats expected`, true);
  }

  const over = await api("/roll", { method: "POST", token });
  ok(
    "the sixth roll -> 429 DAILY_LIMIT_REACHED",
    over.status === 429 && over.data.error?.code === "DAILY_LIMIT_REACHED",
    over.data,
  );

  const today = await api("/roll/today", { token });
  ok(
    "today replays all 5 rolls, oldest slot first",
    today.status === 200 &&
      today.data.data.length === 5 &&
      JSON.stringify(today.data.data.map((d: { roll_seq: number }) => d.roll_seq)) === "[1,2,3,4,5]",
    today.data,
  );
  ok(
    "today's entries carry the same recipes that were drawn",
    JSON.stringify(today.data.data.map((d: { recipe: { recipe_id: number } | null }) => d.recipe?.recipe_id ?? null)) ===
      JSON.stringify(drawn),
    { history: today.data.data?.map((d: { recipe: { recipe_id: number } | null }) => d.recipe?.recipe_id ?? null), drawn },
  );
  ok(
    "today reports the spent quota and costs nothing itself",
    today.data.used === 5 && today.data.rolls_remaining === 0,
    { used: today.data.used, remaining: today.data.rolls_remaining },
  );

  const quotaEnd = await api("/roll/quota", { token });
  ok(
    "quota agrees with today",
    quotaEnd.data.used === 5 && quotaEnd.data.rolls_remaining === 0,
    quotaEnd.data,
  );

  // the cap is a DB invariant, not an app promise (ADR-016 §3): prove the
  // constraint rejects a sixth slot even when the service is bypassed.
  {
    const { db } = await import("../src/db");
    const { dailyRoll, users } = await import("../src/db/schema");
    const { appToday } = await import("../src/shared/utils/app-date");
    const { eq } = await import("drizzle-orm");
    const [me] = await db
      .select({ userId: users.userId })
      .from(users)
      .where(eq(users.username, SMOKE_USER.username))
      .limit(1);
    let rejected = false;
    try {
      await db.insert(dailyRoll).values({
        userId: me!.userId,
        rollDate: appToday(),
        rollSeq: 6,
        recipeId: null,
        quoteId: null,
      });
    } catch {
      rejected = true;
    }
    ok("a direct INSERT of roll_seq = 6 is rejected by the check constraint", rejected);

    let duplicateRejected = false;
    try {
      await db.insert(dailyRoll).values({
        userId: me!.userId,
        rollDate: appToday(),
        rollSeq: 1,
        recipeId: null,
        quoteId: null,
      });
    } catch (err) {
      const { isRollSeqConflict } = await import(
        "../src/modules/roll/repositories/roll.repository"
      );
      // drizzle wraps the driver error — isRollSeqConflict has to walk .cause,
      // or a lost race would 500 instead of retrying.
      duplicateRejected = isRollSeqConflict(err);
    }
    ok("a duplicate slot raises a 23505 that isRollSeqConflict recognises", duplicateRejected);
  }

  // daily_roll rows cascade away with the smoke user in self-cleanup below.
}

section("profile");
{
  const me = await api("/users/me", { token });
  ok("GET /users/me -> 200", me.status === 200 && me.data.username === SMOKE_USER.username);

  const saved = await api("/users/me/saved-recipes", { token });
  ok("saved list contains the favorited recipe", saved.status === 200 && saved.data.data.some((c: { recipe_id: number }) => c.recipe_id === recipeId));

  const aForm = new FormData();
  aForm.append("file", await pngFile("avatar.png"));
  const avatar = await api("/users/me/avatar", { method: "PUT", token, form: aForm });
  ok("avatar upload -> 200 (webp)", avatar.status === 200 && avatar.data.profile_picture_url?.includes(".webp"));

  const vis = await api(`/recipes/${recipeId}/visibility`, { method: "PATCH", token, json: { status: "private" } });
  ok("visibility -> private", vis.status === 200 && vis.data.status === "private");
  const own = await api("/users/me/recipes?status=private", { token });
  ok("own private list shows it", own.status === 200 && own.data.data.some((c: { recipe_id: number }) => c.recipe_id === recipeId));
}

section("admin master");
{
  const asUser = await api("/admin/master/types", { token });
  ok("admin route as normal user -> 403", asUser.status === 403);

  if (adminToken) {
    const types = await api("/admin/master/types", { token: adminToken });
    ok("GET /admin/master/types -> 200 (7 types)", types.status === 200 && types.data.types.length === 7);

    const name = `Smoke Equipment ${TS}`;
    const created = await api("/admin/master/equipment", { method: "POST", token: adminToken, json: { name } });
    ok("create master entry -> 201", created.status === 201 && created.data.name === name);

    const dup = await api("/admin/master/equipment", { method: "POST", token: adminToken, json: { name: name.toLowerCase() } });
    ok("case-insensitive duplicate -> 409", dup.status === 409);

    const del = await api(`/admin/master/equipment/${created.data.id}`, { method: "DELETE", token: adminToken });
    ok("soft delete -> 204", del.status === 204);

    const revived = await api("/admin/master/equipment", { method: "POST", token: adminToken, json: { name } });
    ok("re-create reactivates the same row (ADR-003)", revived.status === 201 && revived.data.id === created.data.id);
    await api(`/admin/master/equipment/${created.data.id}`, { method: "DELETE", token: adminToken }); // leave it inactive

    // a soft-deleted ingredient referenced by id on recipe save is reactivated (ADR-003)
    const ingName = `Smoke Reactivate ${TS}`;
    const ing = await api("/admin/master/ingredients", { method: "POST", token: adminToken, json: { name: ingName } });
    ok("create ingredient master -> 201", ing.status === 201);
    const softDel = await api(`/admin/master/ingredients/${ing.data.id}`, { method: "DELETE", token: adminToken });
    ok("soft delete ingredient -> 204", softDel.status === 204);

    const reuseForm = new FormData();
    reuseForm.append("data", JSON.stringify({ ingredients: [{ ingredient_id: ing.data.id }] }));
    const reuse = await api(`/recipes/${recipeId}`, { method: "PATCH", token, form: reuseForm });
    ok("recipe save by soft-deleted ingredient_id -> 200", reuse.status === 200 && reuse.data.ingredients?.[0]?.ingredient_id === ing.data.id, reuse.data);

    const relist = await api("/admin/master/ingredients", { token: adminToken });
    const back = relist.data?.data?.find((r: { id: number; is_active?: boolean }) => r.id === ing.data.id);
    ok("the referenced ingredient is reactivated (is_active=true)", relist.status === 200 && back?.is_active === true, back);

    // same reactivation path for equipment — `created.data.id` was left inactive above
    const eqReuseForm = new FormData();
    eqReuseForm.append("data", JSON.stringify({ equipment: [{ equipment_id: created.data.id }] }));
    const eqReuse = await api(`/recipes/${recipeId}`, { method: "PATCH", token, form: eqReuseForm });
    ok("recipe save by soft-deleted equipment_id -> 200", eqReuse.status === 200 && eqReuse.data.equipment?.[0]?.id === created.data.id, eqReuse.data);
    const eqRelist = await api("/admin/master/equipment", { token: adminToken });
    const eqBack = eqRelist.data?.data?.find((r: { id: number; is_active?: boolean }) => r.id === created.data.id);
    ok("the referenced equipment is reactivated (is_active=true)", eqRelist.status === 200 && eqBack?.is_active === true, eqBack);
  } else {
    ok("admin flow skipped — admin login failed (run db:seed first)", false);
  }
}

section("cleanup");
{
  const del = await api(`/recipes/${recipeId}`, { method: "DELETE", token });
  ok("delete recipe -> 204 (row cascade + storage files)", del.status === 204);
  const gone = await api(`/recipes/${recipeId}`, { token });
  ok("detail after delete -> 404", gone.status === 404);
}

section("self-cleanup (direct DB — users have no delete endpoint)");
{
  const { db } = await import("../src/db");
  const { users } = await import("../src/db/schema");
  const { storageService, BUCKETS } = await import("../src/shared/services/storage.service");
  const { eq } = await import("drizzle-orm");

  const [me] = await db
    .select({ userId: users.userId, avatarPath: users.profilePicturePath })
    .from(users)
    .where(eq(users.username, SMOKE_USER.username))
    .limit(1);
  if (me) {
    if (me.avatarPath) await storageService.remove(BUCKETS.avatars, [me.avatarPath]);
    await db.delete(users).where(eq(users.userId, me.userId));
    ok(`smoke user ${SMOKE_USER.username} removed (row + avatar file)`, true);
  } else {
    ok("smoke user already gone", true);
  }
}

console.log(`\n${"=".repeat(40)}\nSmoke result: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

export {}; // top-level await requires module context under tsc

