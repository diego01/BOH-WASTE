import { describe, expect, it } from "vitest";
import { parseCaseList, parsePack } from "@/lib/import/caseList";

describe("case list pack sizes", () => {
  it("reads weight, count and liquid packs", () => {
    expect(parsePack("6/6 Lb Bag Case")).toMatchObject({ unit: "LB", perCase: 36 });
    expect(parsePack("10/1 # Bags")).toMatchObject({ unit: "LB", perCase: 10 });
    expect(parsePack("6/7.5lb Jug Case")).toMatchObject({ unit: "LB", perCase: 45 });
    expect(parsePack("20/50 Ct Sleeve Case")).toMatchObject({ unit: "EACH", perCase: 1000 });
    expect(parsePack("8/144 Slice Packets Case")).toMatchObject({ unit: "EACH", perCase: 1152 });
    expect(parsePack("5 Gal. Case")).toMatchObject({ unit: "OZ", perCase: 640 });
    expect(parsePack("2.5 Gallons")).toMatchObject({ unit: "OZ", perCase: 320 });
    expect(parsePack("6/64 Fl. Oz. Jugs")).toMatchObject({ unit: "OZ", perCase: 384 });
    expect(parsePack("3/18 oz. Cartons")).toMatchObject({ unit: "EACH", perCase: 3, alt: { unit: "OZ", perCase: 54 } });
    expect(parsePack("Pound")).toMatchObject({ unit: "LB", perCase: 1, vague: true });
    expect(parsePack("Something odd")).toBeNull();
  });

  it("turns case cost into unit cost and skips unreadable rows", () => {
    const r = parseCaseList(
      "\uFEFFcategory;Item;UOM;Case Cost\nChicken-Filets;Total;Total;\nChicken-Filets;Chicken, Filets;6/6 Lb Bag Case;$142\nBread;Buns;12 Ct Case;\nProduce;Tomatoes;Pound;$27\n".replace(/^\uFEFF/, ""),
    );
    expect(r.products).toHaveLength(2);
    expect(r.products[0]).toMatchObject({ name: "Chicken, Filets", unit: "LB", unitCost: 3.9444, type: "WASTE", suggestedCategory: "Filets" });
    expect(r.emptyRowsSkipped).toBe(2); // the "Total" row and the trailing blank line
    expect(r.issues.map((i) => i.message)).toEqual([expect.stringContaining("Buns"), expect.stringContaining("Tomatoes")]);
  });
});
