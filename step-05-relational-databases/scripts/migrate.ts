import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { connect, readDatabaseUrl } from "./neon.ts";

// A small migration runner for the Neon database (the D1 migrations are run by cf instead).
// It applies the numbered files in db/migrations/ once each, in order, and records them in
// a schema_migrations table, so every branch ends up with the same tables.
//
//   npm run neon:migrate:dev        uses .env.dev      (branch step-05-dev)
//   npm run neon:migrate:step-05    uses .env.step-05  (branch step-05, the deployed one)

const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;
const LOCK_ID = 505_005; // any fixed number: it only has to be the same for every run

type Migration = { name: string; sql: string; checksum: string };

/** Reads the migration files in number order, and refuses a badly named or doubly numbered one. */
function readMigrations(dir: string): Migration[] {
  const names = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  const numbers = new Set<string>();
  return names.map((name) => {
    const number = FILE_NAME.exec(name)?.[1];
    if (!number) throw new Error(`${name} is badly named. Use four digits and a name, such as 0001_flat_sales.sql.`);
    if (numbers.has(number)) throw new Error(`Two migrations use the number ${number}.`);
    numbers.add(number);
    // Windows and Git may switch line endings; that is not a real edit, so ignore it.
    const sql = readFileSync(join(dir, name), "utf8").replaceAll("\r\n", "\n");
    return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  });
}

/** Applies every migration that hasn't run yet and returns their names. */
export async function migrate(url: URL, dir = "db/migrations"): Promise<string[]> {
  // The lock below belongs to one database session, and Neon's pooled hosts don't keep one.
  if (url.hostname.includes("-pooler")) {
    throw new Error("Migrations need Neon's direct connection string. Turn connection pooling off when you copy it.");
  }
  const migrations = readMigrations(dir);
  const db = await connect(url);
  try {
    // Only one run at a time: a second one waits here. Closing the connection frees the lock.
    await db.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
    await db.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name       text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await db.query<{ name: string; checksum: string }>(
      "SELECT name, checksum FROM public.schema_migrations ORDER BY name",
    );
    const applied = new Map(rows.map((row) => [row.name, row.checksum]));

    // Check everything before changing anything.
    const lastApplied = rows.at(-1)?.name ?? "";
    for (const name of applied.keys()) {
      if (!migrations.some((m) => m.name === name)) throw new Error(`${name} already ran, but its file is gone. Put it back.`);
    }
    for (const { name, checksum } of migrations) {
      const before = applied.get(name);
      if (before && before !== checksum) {
        throw new Error(`${name} was edited after it ran. Undo the edit and put the change in a new migration.`);
      }
      if (!before && name < lastApplied) throw new Error(`${name} is numbered before ${lastApplied}, which already ran. Renumber it.`);
    }

    const done: string[] = [];
    for (const { name, sql, checksum } of migrations) {
      if (applied.has(name)) continue;
      // The file and its record are saved together, or not at all.
      await db.query("BEGIN");
      try {
        await db.query(sql);
        await db.query("INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)", [name, checksum]);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw new Error(`${name} failed, and nothing from it was kept: ${(error as Error).message}`);
      }
      done.push(name);
    }
    return done;
  } finally {
    await db.end();
  }
}

// Run only when started from the command line, not when the tests import migrate().
if (import.meta.main) {
  const file = process.argv[2];
  try {
    if (!file) throw new Error("Say which env file to use, such as .env.dev.");
    console.log(`Migrating the database in ${file}`);
    const done = await migrate(readDatabaseUrl(file, "MIGRATION_DATABASE_URL"));
    console.log(done.length ? done.map((name) => `Applied ${name}`).join("\n") : "Nothing to apply: already up to date.");
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
