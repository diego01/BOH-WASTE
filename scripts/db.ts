/**
 * Database CLI.
 *   npm run db:migrate          apply migrations
 *   npm run db:seed             migrations + base config + bootstrap admin
 *   npm run db:seed -- --demo   …plus demo users and the catalog from referencias/inventory.xlsx
 *   npm run db:seed -- --import base config + products and users from referencias/inventory.xlsx (no demo data)
 *   npm run db:reset            delete the local PGlite data dir (dev only)
 *   npm run test-env:setup      (re)create the local TEST database with demo data
 *   npm run supabase:setup      migrations + base config + products/users from inventory.xlsx on Supabase (.env.supabase)
 *   npm run supabase:migrate    apply new migrations on Supabase
 *   npm run neon:setup / neon:migrate   same, on Neon (.env.neon)
 *
 * With local PGlite, stop `npm run dev` first: the data dir is single-process.
 */
import { config } from "dotenv";
import { TEST_PGLITE_DIR } from "./testEnvPaths";
// --test: a separate local test database with demo data (never the real local DB or Supabase).
if (process.argv.includes("--test")) {
  process.env.PGLITE_DIR = TEST_PGLITE_DIR;
  process.env.DATABASE_URL = "";
}
// --supabase / --neon: use a hosted database from .env.supabase / .env.neon (git-ignored).
const hosted = ["supabase", "neon"].find((h) => process.argv.includes(`--${h}`));
if (hosted) config({ path: `.env.${hosted}`, override: true, quiet: true });
config({ path: [".env.local", ".env"], quiet: true });
if (hosted && !process.env.DATABASE_URL) {
  console.error(`Missing DATABASE_URL in waste-app/.env.${hosted}`);
  process.exit(1);
}
import { randomInt } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { closeDb, getDb } from "../src/db";
import { seedBase, seedBootstrapAdmin, seedDemoAllowances, seedDemoUsers } from "../src/db/seed";
import { seedDemoEntries } from "../src/db/seedDemoEntries";
import { decodeText, parseCaseList, reconcileCaseList } from "../src/lib/import/caseList";
import { parseInventory } from "../src/lib/import/inventory";
import { applyImport } from "../src/lib/import/apply";

function flagValue(flags: string[], name: string): string | undefined {
  const i = flags.indexOf(name);
  return i >= 0 ? flags[i + 1] : undefined;
}

const migrationsFolder = path.join(process.cwd(), "drizzle");

async function migrate() {
  const db = getDb();
  if (process.env.DATABASE_URL) await migratePg(db as never, { migrationsFolder });
  else await migratePglite(db, { migrationsFolder });
  console.log("✓ migrations applied");
}

async function main() {
  const [cmd, ...flags] = process.argv.slice(2);

  if (cmd === "reset") {
    if (process.env.DATABASE_URL) throw new Error("db:reset only works with local PGlite");
    const dir = process.env.PGLITE_DIR ?? "./.data/pglite";
    rmSync(dir, { recursive: true, force: true });
    console.log(`✓ removed ${dir}`);
    return;
  }

  await migrate();
  if (cmd === "migrate") return;

  if (cmd === "seed") {
    const db = getDb();
    await seedBase(db);
    console.log("✓ base config (store, BOH area, categories, reasons, dayparts, operating days)");

    if (flags.includes("--demo")) {
      await seedDemoUsers(db);
      console.log("✓ demo users (see .env.example for PINs)");
      const file = path.join(process.cwd(), "..", "referencias", "inventory.xlsx");
      if (existsSync(file)) {
        const parsed = await parseInventory(readFileSync(file));
        const r = await applyImport(db, parsed, { categories: {}, types: {}, importUsers: false }, null);
        console.log(`✓ catalog from inventory.xlsx: ${r.productsCreated} new, ${r.productsUpdated} updated`);
        await seedDemoAllowances(db);
        console.log("✓ demo allowances for 2026-09 and 2026-10 (Chicken, Filets $200 in Oct; Nuggets & Strips)");
        const n = await seedDemoEntries(db);
        console.log(n ? `✓ ${n} demo entries (Sep 1 – Oct 4, 2026)` : "· demo entries skipped (history already present)");
      } else {
        console.warn(`! ${file} not found, catalog skipped`);
      }
    }

    if (flags.includes("--import")) {
      // Real start: catalog + users from referencias/inventory.xlsx, no demo data.
      // --file <path> picks another Excel; users are imported only with --with-users.
      const file = flagValue(flags, "--file") ?? path.join(process.cwd(), "..", "referencias", "inventory.xlsx");
      // .csv / .txt = supplier case list (costs per case, converted to per-unit).
      const parsed = /\.(csv|txt)$/i.test(file)
        ? await reconcileCaseList(db, parseCaseList(decodeText(readFileSync(file))))
        : await parseInventory(readFileSync(file));
      for (const i of parsed.issues) console.log(`${i.level === "info" ? "·" : "!"} ${i.message.split("||")[0]}`);
      const r = await applyImport(db, parsed, { categories: {}, types: {}, importUsers: flags.includes("--with-users") }, null);
      console.log(`✓ ${path.basename(file)}: ${r.productsCreated} new products, ${r.productsUpdated} updated, ${r.usersCreated} users`);
    }

    // First Admin: --admin-email <email> --admin-name <name>. A random temporary PIN is written to
    // ADMIN-PIN.txt (git-ignored) instead of the console; it must be changed at first sign-in.
    const adminEmail = flagValue(flags, "--admin-email") ?? process.env.BOOTSTRAP_ADMIN_EMAIL;
    const adminName = flagValue(flags, "--admin-name") ?? process.env.BOOTSTRAP_ADMIN_NAME ?? "Admin";
    if (adminEmail) {
      const pin = process.env.BOOTSTRAP_ADMIN_PIN ?? String(randomInt(0, 100_000_000)).padStart(8, "0");
      if (await seedBootstrapAdmin(db, adminName, adminEmail, pin)) {
        if (!process.env.BOOTSTRAP_ADMIN_PIN) {
          writeFileSync("ADMIN-PIN.txt", `Email: ${adminEmail.toLowerCase()}
Temporary PIN: ${pin}
Delete this file after your first sign-in.
`);
          console.log(`✓ first Admin ${adminEmail.toLowerCase()} — temporary PIN saved in waste-app/ADMIN-PIN.txt`);
        } else console.log(`✓ first Admin ${adminEmail.toLowerCase()} (must change PIN)`);
      } else console.log("· an Admin already exists; none created");
    }
    return;
  }

  throw new Error(`Unknown command "${cmd}"`);
}

main()
  .then(() => closeDb())
  .catch(async (e) => {
    console.error(e);
    await closeDb();
    process.exit(1);
  });
