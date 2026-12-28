import { expect, it } from "vitest";
import { withReadOnlyDb } from "../src/db";
import { TEST_PREFIX } from "./test-prefix";

// The Worker's database helper, from the Workers runtime to this run's own Postgres database.

it("connects to this run's database, with the migrations applied", async () => {
  const row = await withReadOnlyDb(
    async (db) =>
      (await db.query("SELECT current_database() AS name, to_regclass('public.schema_migrations') IS NOT NULL AS migrated")).rows[0],
  );
  expect(row.name.startsWith(TEST_PREFIX)).toBe(true);
  expect(row.migrated).toBe(true);
}, 30_000);

it("can't change data", async () => {
  await expect(withReadOnlyDb((db) => db.query("CREATE TABLE should_never_exist (id int)"))).rejects.toMatchObject({
    code: "25006", // Postgres: can't write in a read-only transaction
  });
}, 30_000);
