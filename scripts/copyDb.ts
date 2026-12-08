/**
 * Copies every table from one hosted database to another, keeping ids.
 *   npm run db:copy -- --from supabase --to neon
 * Reads DATABASE_URL from .env.<from> and .env.<to>. The target must already
 * have the schema (npm run neon:migrate) and be empty; nothing is deleted.
 */
import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import { getTableName, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PgTable } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { pgConnection } from "../src/db";
import * as schema from "../src/db/schema";

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function connect(envName: string) {
  const url = parse(readFileSync(`.env.${envName}`)).DATABASE_URL;
  if (!url) throw new Error(`Missing DATABASE_URL in .env.${envName}`);
  const pool = new Pool({ ...pgConnection(url), max: 2 });
  return { pool, db: drizzle(pool, { schema }) };
}

// Parents before children.
const TABLES: PgTable[] = [
  schema.store,
  schema.users,
  schema.areas,
  schema.categories,
  schema.products,
  schema.productCategories,
  schema.reasons,
  schema.dayparts,
  schema.dinnerClose,
  schema.operatingWeekdays,
  schema.holidays,
  schema.allowanceMonths,
  schema.allowances,
  schema.allowanceProducts,
  schema.wasteEntries,
  schema.auditLog,
];
const SERIAL_TABLES = ["store", "areas", "categories", "products", "reasons", "allowances", "audit_log"];

async function main() {
  const fromName = arg("from");
  const toName = arg("to");
  if (!fromName || !toName || fromName === toName) throw new Error("Usage: npm run db:copy -- --from supabase --to neon");
  const from = connect(fromName);
  const to = connect(toName);

  for (const table of TABLES) {
    const name = getTableName(table);
    const [{ n }] = (await to.db.execute(sql`select count(*)::int as n from ${table}`)).rows as { n: number }[];
    if (n > 0) throw new Error(`Target table "${name}" is not empty (${n} rows). Copy only into a fresh database.`);
  }

  for (const table of TABLES) {
    const name = getTableName(table);
    let rows = (await from.db.select().from(table)) as Record<string, unknown>[];
    // Removals point at the entry they correct: insert originals first.
    if (table === schema.wasteEntries) rows = [...rows.filter((r) => !r.correctsEntryId), ...rows.filter((r) => r.correctsEntryId)];
    for (let i = 0; i < rows.length; i += 300) await to.db.insert(table).values(rows.slice(i, i + 300) as never);
    if (SERIAL_TABLES.includes(name)) {
      await to.db.execute(sql.raw(`select setval(pg_get_serial_sequence('"${name}"', 'id'), coalesce((select max(id) from "${name}"), 1))`));
    }
    console.log(`✓ ${name}: ${rows.length}`);
  }

  await from.pool.end();
  await to.pool.end();
  console.log("Done.");
}

main().catch((e) => {
  console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, "<url>"));
  process.exit(1);
});
