/**
 * AdminMasterService unit tests with an in-memory mock repository — duplicate
 * handling (case-insensitive), reactivation (ADR-003), tier rules + recalc
 * (ADR-012), soft delete.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import {
  AdminMasterService,
  type AdminMasterServiceDeps,
} from "../src/modules/admin-master/services/admin-master.service";
import { AppError } from "../src/shared/utils/errors";
import type {
  AdminMasterRepository,
  MasterRow,
} from "../src/modules/admin-master/repositories/admin-master.repository";
import type { MasterTypeParam } from "../src/modules/masters/dto/masters.dto";

type State = {
  rows: Map<MasterTypeParam, MasterRow[]>;
  recalcCount: number;
  nextId: number;
  uploaded: { bucket: string; path: string }[];
  removed: string[];
};

let state: State;
let service: AdminMasterService;

const row = (over: Partial<MasterRow> = {}): MasterRow => ({
  id: 1,
  name: "Beginner",
  isActive: true,
  createdAt: new Date("2026-07-01T00:00:00Z"),
  iconPath: null,
  minPoints: null,
  inUseCount: 0,
  ...over,
});

beforeEach(() => {
  state = { rows: new Map(), recalcCount: 0, nextId: 100, uploaded: [], removed: [] };
  const rowsOf = (type: MasterTypeParam) => {
    if (!state.rows.has(type)) state.rows.set(type, []);
    return state.rows.get(type)!;
  };
  const repo = {
    list: async (type: MasterTypeParam, includeInactive: boolean) =>
      rowsOf(type).filter((r) => includeInactive || r.isActive),
    findById: async (type: MasterTypeParam, id: number) =>
      rowsOf(type).find((r) => r.id === id) ?? null,
    findByName: async (type: MasterTypeParam, name: string) =>
      rowsOf(type).find((r) => r.name.toLowerCase() === name.toLowerCase()) ?? null,
    findByMinPoints: async (minPoints: number, excludeId?: number) =>
      rowsOf("tiers").find((r) => r.minPoints === minPoints && r.id !== excludeId) ?? null,
    insert: async (type: MasterTypeParam, input: { name: string; minPoints?: number }) => {
      const created = row({
        id: state.nextId++,
        name: input.name,
        minPoints: input.minPoints ?? null,
      });
      rowsOf(type).push(created);
      return created.id;
    },
    update: async (
      type: MasterTypeParam,
      id: number,
      patch: { name?: string; minPoints?: number; isActive?: boolean },
    ) => {
      const r = rowsOf(type).find((x) => x.id === id);
      if (!r) return;
      if (patch.name !== undefined) r.name = patch.name;
      if (patch.minPoints !== undefined) r.minPoints = patch.minPoints;
      if (patch.isActive !== undefined) r.isActive = patch.isActive;
    },
    setIconPath: async (type: MasterTypeParam, id: number, iconPath: string | null) => {
      const r = rowsOf(type).find((x) => x.id === id);
      if (r) r.iconPath = iconPath;
    },
    recalcAllUserTiers: async () => {
      state.recalcCount += 1;
    },
  };
  const storage = {
    upload: async (bucket: string, path: string) => {
      state.uploaded.push({ bucket, path });
      return path;
    },
    remove: async (_bucket: string, paths: string[]) => {
      state.removed.push(...paths);
    },
    publicUrl: (bucket: string, path: string) => `https://cdn.test/${bucket}/${path}`,
  };
  // identity "processing" — the real resize/WebP path is covered by media-processing.test.ts
  const media = { processImage: async (file: File) => file };
  service = new AdminMasterService({
    repo: repo as unknown as AdminMasterRepository,
    storage: storage as unknown as AdminMasterServiceDeps["storage"],
    media,
  });
});

const iconFile = () => new File([new Uint8Array([1, 2, 3])], "icon.png", { type: "image/png" });

const expectAppError = async (fn: () => Promise<unknown>, status: number, code: string) => {
  try {
    await fn();
    throw new Error(`expected AppError ${code}`);
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).statusCode).toBe(status);
    expect((e as AppError).code).toBe(code);
  }
};

describe("list", () => {
  it("filters inactive by default; include_inactive shows all", async () => {
    state.rows.set("categories", [
      row({ id: 1, name: "Thai" }),
      row({ id: 2, name: "Dessert", isActive: false }),
    ]);
    expect((await service.list("categories", undefined)).data).toHaveLength(1);
    expect((await service.list("categories", "true")).data).toHaveLength(2);
  });

  it("exposes min_points only for tiers", async () => {
    state.rows.set("tiers", [row({ id: 1, name: "Bronze", minPoints: 0 })]);
    const res = await service.list("tiers", undefined);
    expect(res.data[0]).toMatchObject({ name: "Bronze", min_points: 0 });
  });
});

describe("create", () => {
  it("creates a new entry", async () => {
    const res = await service.create("equipment", { name: "Pot" });
    expect(res).toMatchObject({ name: "Pot", is_active: true, in_use_count: 0 });
    expect(state.recalcCount).toBe(0); // non-tier -> no recalc
  });

  it("409 DUPLICATE_ENTRY on a case-insensitive name clash", async () => {
    state.rows.set("skill-levels", [row({ id: 1, name: "Beginner" })]);
    await expectAppError(
      () => service.create("skill-levels", { name: "beginner" }),
      409,
      "DUPLICATE_ENTRY",
    );
  });

  it("reactivates an inactive entry instead of creating a new row (ADR-003)", async () => {
    state.rows.set("categories", [row({ id: 7, name: "Dessert", isActive: false })]);
    const res = await service.create("categories", { name: "Dessert" });
    expect(res.id).toBe(7); // same row
    expect(res.is_active).toBe(true);
    expect(state.rows.get("categories")).toHaveLength(1); // no new row
  });

  it("tiers require min_points", async () => {
    await expectAppError(
      () => service.create("tiers", { name: "Gold" }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("tiers reject a duplicate min_points and recalc on success", async () => {
    state.rows.set("tiers", [row({ id: 1, name: "Bronze", minPoints: 0 })]);
    await expectAppError(
      () => service.create("tiers", { name: "Silver", min_points: 0 }),
      409,
      "DUPLICATE_ENTRY",
    );
    expect(state.recalcCount).toBe(0);
    await service.create("tiers", { name: "Silver", min_points: 100 });
    expect(state.recalcCount).toBe(1); // decision 2026-07-10: recalc on every tier mutation
  });
});

describe("update", () => {
  it("404 ENTRY_NOT_FOUND for a missing id", async () => {
    await expectAppError(
      () => service.update("equipment", 99, { name: "Wok" }),
      404,
      "ENTRY_NOT_FOUND",
    );
  });

  it("409 when renaming onto another entry (case-insensitive), self-rename ok", async () => {
    state.rows.set("equipment", [row({ id: 1, name: "Pot" }), row({ id: 2, name: "Wok" })]);
    await expectAppError(
      () => service.update("equipment", 1, { name: "wok" }),
      409,
      "DUPLICATE_ENTRY",
    );
    const res = await service.update("equipment", 1, { name: "POT" }); // same row, new casing
    expect(res.name).toBe("POT");
  });

  it("tier min_points update runs the recalc (ADR-012)", async () => {
    state.rows.set("tiers", [
      row({ id: 1, name: "Bronze", minPoints: 0 }),
      row({ id: 2, name: "Silver", minPoints: 100 }),
    ]);
    await expectAppError(
      () => service.update("tiers", 2, { min_points: 0 }),
      409,
      "DUPLICATE_ENTRY",
    );
    await service.update("tiers", 2, { min_points: 150 });
    expect(state.recalcCount).toBe(1);
  });
});

describe("softDelete", () => {
  it("sets is_active=false and keeps the row (ADR-003)", async () => {
    state.rows.set("categories", [row({ id: 1, name: "Thai" })]);
    await service.softDelete("categories", 1);
    expect(state.rows.get("categories")![0]!.isActive).toBe(false);
    expect(state.recalcCount).toBe(0);
  });

  it("tier delete triggers the recalc", async () => {
    state.rows.set("tiers", [row({ id: 1, name: "Gold", minPoints: 500 })]);
    await service.softDelete("tiers", 1);
    expect(state.recalcCount).toBe(1);
  });

  it("404 for a missing entry", async () => {
    await expectAppError(() => service.softDelete("equipment", 99), 404, "ENTRY_NOT_FOUND");
  });
});

describe("setStatus", () => {
  it("reactivates inactive -> active", async () => {
    state.rows.set("categories", [row({ id: 1, name: "Thai", isActive: false })]);
    const res = await service.setStatus("categories", 1, true);
    expect(res.is_active).toBe(true);
    expect(state.rows.get("categories")![0]!.isActive).toBe(true);
    expect(state.recalcCount).toBe(0);
  });

  it("deactivates active -> inactive", async () => {
    state.rows.set("equipment", [row({ id: 1, name: "Pot" })]);
    const res = await service.setStatus("equipment", 1, false);
    expect(res.is_active).toBe(false);
  });

  it("is idempotent (same state = no update, no recalc)", async () => {
    state.rows.set("tiers", [row({ id: 1, name: "Gold", minPoints: 500 })]);
    await service.setStatus("tiers", 1, true); // already active
    expect(state.recalcCount).toBe(0);
  });

  it("tier status change runs the recalc (ADR-012)", async () => {
    state.rows.set("tiers", [row({ id: 1, name: "Gold", minPoints: 500 })]);
    await service.setStatus("tiers", 1, false);
    expect(state.recalcCount).toBe(1);
  });

  it("404 for a missing entry", async () => {
    await expectAppError(() => service.setStatus("equipment", 99, false), 404, "ENTRY_NOT_FOUND");
  });
});

describe("types", () => {
  it("returns the tab types (units is a master too)", () => {
    expect(service.types()).toEqual({
      types: ["skill-levels", "cooking-methods", "categories", "equipment", "ingredients", "units", "tiers"],
    });
  });
});

describe("used flag", () => {
  it("is false when in_use_count is 0, true otherwise", async () => {
    state.rows.set("units", [
      row({ id: 1, name: "gram", inUseCount: 0 }),
      row({ id: 2, name: "ml", inUseCount: 4 }),
    ]);
    const { data } = await service.list("units", undefined);
    expect(data.find((d) => d.id === 1)!.used).toBe(false);
    expect(data.find((d) => d.id === 2)!.used).toBe(true);
  });
});

describe("icons", () => {
  it("uploads under {type}/{id}/ and stores the path", async () => {
    state.rows.set("categories", [row({ id: 7, name: "Thai" })]);
    const res = await service.setIcon("categories", 7, iconFile());

    expect(state.uploaded).toHaveLength(1);
    expect(state.uploaded[0]!.bucket).toBe("master-icons");
    expect(state.uploaded[0]!.path).toStartWith("categories/7/");
    expect(state.rows.get("categories")![0]!.iconPath).toBe(state.uploaded[0]!.path);
    expect(res.icon_url).toBe(`https://cdn.test/master-icons/${state.uploaded[0]!.path}`);
    expect(state.removed).toEqual([]); // nothing to replace
  });

  it("replacing an icon deletes the previous object", async () => {
    state.rows.set("equipment", [row({ id: 3, name: "Pot", iconPath: "equipment/3/old.webp" })]);
    await service.setIcon("equipment", 3, iconFile());

    expect(state.removed).toEqual(["equipment/3/old.webp"]);
    expect(state.rows.get("equipment")![0]!.iconPath).toBe(state.uploaded[0]!.path);
  });

  it("delete clears the column and removes the object", async () => {
    state.rows.set("units", [row({ id: 2, name: "ml", iconPath: "units/2/i.webp" })]);
    await service.deleteIcon("units", 2);

    expect(state.rows.get("units")![0]!.iconPath).toBeNull();
    expect(state.removed).toEqual(["units/2/i.webp"]);
  });

  it("delete is a no-op when there is no icon", async () => {
    state.rows.set("units", [row({ id: 2, name: "ml" })]);
    await service.deleteIcon("units", 2);
    expect(state.removed).toEqual([]);
  });

  it("404 ENTRY_NOT_FOUND on an unknown id", async () => {
    await expectAppError(
      () => service.setIcon("categories", 999, iconFile()),
      404,
      "ENTRY_NOT_FOUND",
    );
    await expectAppError(() => service.deleteIcon("categories", 999), 404, "ENTRY_NOT_FOUND");
    expect(state.uploaded).toEqual([]);
  });

  it("list exposes icon_url, null when unset", async () => {
    state.rows.set("tiers", [
      row({ id: 1, name: "Bronze", minPoints: 0, iconPath: "tiers/1/b.webp" }),
      row({ id: 2, name: "Silver", minPoints: 10 }),
    ]);
    const { data } = await service.list("tiers", undefined);
    expect(data.find((d) => d.id === 1)!.icon_url).toBe("https://cdn.test/master-icons/tiers/1/b.webp");
    expect(data.find((d) => d.id === 2)!.icon_url).toBeNull();
  });
});
