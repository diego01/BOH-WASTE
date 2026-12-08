import type { DB } from "@/db";
import { schema } from "@/db";
import type { Unit } from "@/db/schema";
import { bi } from "@/lib/i18n";
import type { InventoryParseResult, Issue, ParsedProduct } from "./inventory";

/**
 * Parser for the supplier case list (Inventory_items.csv / .txt):
 *   category ; Item ; UOM ; Case Cost
 * Costs are per CASE, so each row is turned into a per-unit cost from its pack
 * size ("6/6 Lb Bag Case" → 36 lb). Liquids become fluid ounces. Rows whose
 * pack can't be read, or with no cost, are left out and listed as warnings.
 */

const OZ_PER_GALLON = 128;
const OZ_PER_LITER = 33.814;

export type Pack = {
  unit: Unit;
  perCase: number;
  /** Same case measured another way ("3/18 oz" = 3 cartons or 54 oz), to match an existing product. */
  alt?: { unit: Unit; perCase: number };
  /** The UOM names a single unit ("Pound", "Each"), so the cost may really be per case. */
  vague?: boolean;
};

/** How many units of what a case holds, from strings like "20/50 Ct Sleeve Case". */
export function parsePack(raw: string): Pack | null {
  const s = raw.trim().toLowerCase();
  if (s === "pound") return { unit: "LB", perCase: 1, vague: true };
  if (s === "each" || s === "head") return { unit: "EACH", perCase: 1, vague: true };
  if (s === "fluid ounce") return { unit: "OZ", perCase: 1, vague: true };

  const m = s.match(/^(?:(\d+(?:\.\d+)?)\s*\/\s*)?(\d*\.?\d+)\s*(lb|#|ct|each|slice|gal(?:lon)?s?|liters?|fl\.?\s*oz|oz)(?![a-z])/);
  if (!m) return null;
  const outer = m[1] ? Number(m[1]) : 1;
  const inner = Number(m[2]);
  const token = m[3].replace(/\s/g, "");
  if (!(outer > 0 && inner > 0)) return null;

  if (token === "lb" || token === "#") return { unit: "LB", perCase: outer * inner };
  if (token === "ct" || token === "each" || token === "slice") return { unit: "EACH", perCase: outer * inner };
  if (token.startsWith("gal")) return { unit: "OZ", perCase: outer * inner * OZ_PER_GALLON };
  if (token.startsWith("liter")) return { unit: "OZ", perCase: outer * inner * OZ_PER_LITER };
  if (token.startsWith("fl")) return { unit: "OZ", perCase: outer * inner };
  // "36/3 oz Packets", "12/15 oz cans": count the packets/cans; a bare "16 oz" is ounces.
  return m[1] ? { unit: "EACH", perCase: outer, alt: { unit: "OZ", perCase: outer * inner } } : { unit: "OZ", perCase: inner };
}

/** Existing app chips for the chicken categories; other file categories are used as they are. */
const CATEGORY_MAP: Record<string, string> = {
  "chicken-breakfast": "Filets",
  "chicken-filets": "Filets",
  "chicken-grilled filets": "Filets",
  "chicken-spicy": "Filets",
  "chicken-nuggets": "Nuggets",
  "chicken-grilled nuggets": "Nuggets",
  "chicken-strips": "Strips",
  "waffle potato fries": "Sides",
  dessert: "Desserts",
};

/** Same product under another name in the older catalog: list name → catalog name. */
const ALIASES: Record<string, string> = {
  "egg, scrambled blend": "eggs scramble",
};

function splitLine(line: string, sep: string): string[] {
  // Simple CSV: quoted fields may contain the separator; "" is an escaped quote.
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out.map((v) => v.trim());
}

export function decodeText(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  const s = buf.toString("utf8");
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

/** True when the file looks like the case list (header has Item + UOM + Case Cost). */
export function isCaseList(text: string): boolean {
  const head = text.split(/\r?\n/, 1)[0].toLowerCase();
  return head.includes("item") && head.includes("uom") && head.includes("case cost");
}

/** Per-row pack details the DB step needs (alternate unit, case cost). */
export type CaseListResult = InventoryParseResult & { packs: Record<number, Pack & { caseCost: number }> };

export function parseCaseList(text: string): CaseListResult {
  const lines = text.split(/\r?\n/);
  const header = lines[0] ?? "";
  const sep = [";", "\t", ","].map((c) => [c, header.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const cols = splitLine(header, sep).map((h) => h.toLowerCase());
  const at = (name: string) => cols.findIndex((c) => c === name);
  const iCat = at("category");
  const iItem = at("item");
  const iUom = at("uom");
  const iCost = at("case cost");
  if (iItem < 0 || iUom < 0 || iCost < 0) throw new Error(bi("Missing columns Item / UOM / Case Cost", "Faltan las columnas Item / UOM / Case Cost"));

  const products: ParsedProduct[] = [];
  const issues: Issue[] = [];
  const skipped: { row: number; label: string }[] = [];
  const vague: { row: number; label: string }[] = [];
  const packs: CaseListResult["packs"] = {};
  const seen = new Map<string, number>();
  let emptyRowsSkipped = 0;

  for (let r = 1; r < lines.length; r++) {
    const row = r + 1;
    const f = splitLine(lines[r], sep);
    const name = (f[iItem] ?? "").replace(/\s+/g, " ").trim();
    const uom = f[iUom] ?? "";
    if (!name || (name === "Total" && uom === "Total")) {
      emptyRowsSkipped++;
      continue;
    }
    const category = iCat >= 0 ? (f[iCat] ?? "").trim() : "";
    const caseCost = Number((f[iCost] ?? "").replace(/[$,\s]/g, ""));
    const pack = parsePack(uom);
    if (!pack || !(caseCost > 0)) {
      skipped.push({ row, label: `${name} (${uom || "—"}${caseCost > 0 ? "" : ", no cost"})` });
      continue;
    }
    const key = name.toLowerCase();
    if (seen.has(key)) {
      issues.push({ level: "warning", message: bi(`Duplicate item "${name}" — kept the first one`, `Producto repetido "${name}" — se dejó el primero`), rows: [seen.get(key)!, row] });
      continue;
    }
    seen.set(key, row);
    packs[row] = { ...pack, caseCost };
    if (pack.vague) vague.push({ row, label: `${name} (${uom} $${caseCost})` });
    products.push({
      row,
      rawName: name,
      name,
      code: null,
      unit: pack.unit,
      rawUnit: uom,
      unitCost: Math.round((caseCost / pack.perCase) * 10000) / 10000,
      type: "WASTE",
      rawType: "",
      dayparts: [],
      parteDelDiaOriginal: "",
      daypartsProvisional: true,
      suggestedCategory: category ? (CATEGORY_MAP[category.toLowerCase()] ?? category) : null,
      errors: [],
    });
  }

  if (skipped.length) {
    issues.unshift({
      level: "warning",
      message: bi(
        `${skipped.length} item(s) left out because the pack size or cost can't be read: ${skipped.map((s) => s.label).join("; ")}`,
        `${skipped.length} producto(s) no se importan porque no se puede leer el empaque o el costo: ${skipped.map((s) => s.label).join("; ")}`,
      ),
      rows: skipped.map((s) => s.row),
    });
  }
  if (vague.length) {
    issues.push({
      level: "warning",
      message: bi(
        `Check the cost of ${vague.length} item(s): the list gives one unit ("Pound", "Each"…), so the case price was used as the unit price: ${vague.map((v) => v.label).join("; ")}`,
        `Revisa el costo de ${vague.length} producto(s): la lista dice una sola unidad ("Pound", "Each"…), así que se usó el precio de la caja como precio unitario: ${vague.map((v) => v.label).join("; ")}`,
      ),
      rows: vague.map((v) => v.row),
    });
  }

  return { sheetName: "CSV", products, users: [], usersSheetName: null, emptyRowsSkipped, issues, packs };
}

/** A cost jump bigger than this on an existing product is kept for review instead of applied. */
const MAX_COST_CHANGE = 0.25;

/**
 * Products already in the catalog keep their name, code, type, dayparts and
 * unit. Their cost is refreshed when the list measures them in the same unit
 * (or can be converted) and the change is within 25%; otherwise they keep
 * their current cost and are listed for review.
 */
export async function reconcileCaseList(db: DB, parsed: CaseListResult): Promise<InventoryParseResult> {
  const existing = await db.select().from(schema.products);
  const byName = new Map(existing.map((e) => [e.name.toLowerCase(), e]));
  const otherUnit: string[] = [];
  const bigChange: string[] = [];
  const products = parsed.products.map((p) => {
    const key = p.name.toLowerCase();
    const e = byName.get(key) ?? byName.get(ALIASES[key] ?? "");
    if (!e) return p;
    const pack = parsed.packs[p.row];
    const current = Number(e.unitCost);
    let cost: number | null = null;
    if (e.unit === p.unit) cost = p.unitCost;
    else if (pack?.alt && pack.alt.unit === e.unit) cost = Math.round((pack.caseCost / pack.alt.perCase) * 10000) / 10000;
    if (cost === null) {
      otherUnit.push(`${e.name} (${e.unit} ≠ ${p.unit})`);
      cost = current;
    } else if (current > 0 && Math.abs(cost - current) / current > MAX_COST_CHANGE) {
      bigChange.push(`${e.name} ($${current} → $${cost})`);
      cost = current;
    }
    return {
      ...p,
      name: e.name,
      code: e.code,
      type: e.type,
      parteDelDiaOriginal: e.parteDelDiaOriginal ?? "",
      daypartsProvisional: false, // existing products keep their dayparts
      unit: e.unit,
      unitCost: cost,
    };
  });
  const issues = [...parsed.issues];
  if (otherUnit.length) {
    issues.push({
      level: "info",
      message: bi(
        `Kept the current unit and cost of ${otherUnit.length} product(s) the list measures differently: ${otherUnit.join("; ")}`,
        `Se mantuvo la unidad y el costo actuales de ${otherUnit.length} producto(s) que la lista mide distinto: ${otherUnit.join("; ")}`,
      ),
    });
  }
  if (bigChange.length) {
    issues.push({
      level: "warning",
      message: bi(
        `Cost changes over 25% were not applied; check them in Products: ${bigChange.join("; ")}`,
        `No se aplicaron cambios de costo mayores al 25%; revísalos en Productos: ${bigChange.join("; ")}`,
      ),
    });
  }
  return { ...parsed, products, issues };
}
