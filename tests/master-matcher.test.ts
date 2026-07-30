/**
 * Name → master-row matching for image search (2026-07-29). The row set below
 * is taken from the real `ingredient` / `master_equipment` tables, including
 * the duplicate pairs (Egg/Eggs, Onion/Onions) that motivated the change and
 * the near-misses that must NOT match.
 */
import { describe, expect, it } from "bun:test";
import {
  buildMasterIndex,
  matchDetected,
  matchName,
  normalizeName,
} from "../src/modules/search/services/master-matcher";

const ROWS = [
  { id: 14, name: "Egg" },
  { id: 43, name: "Eggs" },
  { id: 26, name: "Ice" },
  { id: 60, name: "Rice" },
  { id: 61, name: "Rice Noodles" },
  { id: 62, name: "Sushi Rice" },
  { id: 30, name: "Milk" },
  { id: 31, name: "Coconut milk" },
  { id: 32, name: "Buttermilk" },
  { id: 40, name: "Onion" },
  { id: 41, name: "Onions" },
  { id: 50, name: "Black Pepper" },
  { id: 51, name: "Potatoes" },
  { id: 52, name: "Cheddar Cheese" },
];

const index = buildMasterIndex(ROWS);
const ids = (candidates: string[]) => matchName(index, candidates).map((r) => r.id);

describe("normalizeName", () => {
  it("lowercases, collapses whitespace and strips punctuation", () => {
    expect(normalizeName("  Black   Pepper ")).toBe("black pepper");
    expect(normalizeName("Egg (boiled)")).toBe("egg boiled");
  });

  it("singularises the last word only", () => {
    expect(normalizeName("Eggs")).toBe("egg");
    expect(normalizeName("Rice Noodles")).toBe("rice noodle");
    expect(normalizeName("Potatoes")).toBe("potato");
    expect(normalizeName("Onions")).toBe("onion");
  });

  it("leaves words that only look plural alone", () => {
    // -e, -ss and -us endings are not plurals
    expect(normalizeName("Cheddar Cheese")).toBe("cheddar cheese");
    expect(normalizeName("Glass")).toBe("glass");
    expect(normalizeName("Hummus")).toBe("hummus");
  });

  it("keeps Thai text intact for the day master data carries it", () => {
    expect(normalizeName(" ไข่ไก่ ")).toBe("ไข่ไก่");
  });
});

describe("matchName — normalized exact", () => {
  it("reaches every row sharing the normalized name", () => {
    // the whole point: one photo of eggs, both duplicate rows
    expect(ids(["egg"])).toEqual([14, 43]);
    expect(ids(["EGGS"])).toEqual([14, 43]);
    expect(ids(["Onions"])).toEqual([40, 41]);
  });

  it("does not let a generic name reach the specific rows", () => {
    expect(ids(["Rice"])).toEqual([60]); // not Rice Noodles / Sushi Rice
    expect(ids(["Milk"])).toEqual([30]); // not Coconut milk / Buttermilk
  });

  it("prefers an exact hit on a later candidate over a fallback on an earlier one", () => {
    // "Chicken Egg" would fall back to Egg, but "Rice" is exact — exact wins
    expect(ids(["Chicken Egg", "Rice"])).toEqual([60]);
  });
});

describe("matchName — reverse containment fallback", () => {
  it("finds the master name inside a longer detected name", () => {
    expect(ids(["Chicken Egg"])).toEqual([14, 43]);
    expect(ids(["Ground Black Pepper"])).toEqual([50]);
  });

  it("matches whole words only, so Ice cannot hide inside Rice", () => {
    expect(ids(["Brown Rice"])).toEqual([60]);
    expect(ids(["Iceberg Lettuce"])).toEqual([]);
  });

  it("takes the most specific master name when several are contained", () => {
    // "sushi rice" contains both "rice" and "sushi rice"
    expect(ids(["Fresh Sushi Rice"])).toEqual([62]);
  });

  it("returns nothing when no master name appears", () => {
    expect(ids(["Charcoal Stove", "เตาถ่าน"])).toEqual([]);
  });
});

describe("matchDetected", () => {
  it("pools every detection, deduped by id, in detection order", () => {
    const rows = matchDetected(index, [
      { th: "ไข่", en: "Eggs" },
      { th: "ไข่ไก่", en: "Chicken Egg" }, // same rows again
      { th: "ข้าว", en: "Rice" },
      { th: "ไม่มีในระบบ", en: "Unknown Thing" },
    ]);
    expect(rows.map((r) => r.id)).toEqual([14, 43, 60]);
  });

  it("tries the English name first, then the Thai one", () => {
    // master data is English-only today, so a Thai-only detection finds nothing
    expect(matchDetected(index, [{ th: "ไข่", en: "" }])).toEqual([]);
    expect(matchDetected(index, [{ th: "", en: "egg" }]).map((r) => r.id)).toEqual([14, 43]);
  });
});
