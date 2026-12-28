import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../../scripts/migrate.ts";
import { connect } from "../../scripts/neon.ts";
import { createTestDatabase, dropTestDatabase, newTestDatabaseName, readTestBranch, withDatabase } from "./test-database.ts";

// The runner against real Postgres, in a database of its own, with small made-up migrations.

describe("migrate", () => {
  const branch = readTestBranch();
  const name = newTestDatabaseName();
  const url = withDatabase(branch, name);
  let admin: Client;
  let db: Client;
  let dir: string;
  const write = (file: string, sql: string) => writeFileSync(join(dir, file), sql);
  const tableExists = async (table: string) =>
    (await db.query("SELECT to_regclass($1) IS NOT NULL AS found", [`public.${table}`])).rows[0].found;

  beforeAll(async () => {
    admin = await connect(branch);
    await createTestDatabase(admin, name);
    db = await connect(url);
  });
  afterAll(async () => {
    await db?.end();
    await dropTestDatabase(admin, name);
    await admin.end();
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "step-05-migrations-"));
    await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public"); // start each test empty
    write("0001_items.sql", "CREATE TABLE items (id int PRIMARY KEY);");
    // Only works after 0001, so it also proves the order.
    write("0002_lines.sql", "CREATE TABLE lines (item_id int REFERENCES items (id));");
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  it("applies files in order, once each", async () => {
    expect(await migrate(url, dir)).toEqual(["0001_items.sql", "0002_lines.sql"]);
    expect(await migrate(url, dir)).toEqual([]);
    write("0003_more.sql", "CREATE TABLE more (id int);");
    expect(await migrate(url, dir)).toEqual(["0003_more.sql"]);
  });

  it("applies each file once when two runs start together", async () => {
    const runs = await Promise.all([migrate(url, dir), migrate(url, dir)]);
    expect(runs.flat().sort()).toEqual(["0001_items.sql", "0002_lines.sql"]);
  });

  it("keeps nothing from a file that fails", async () => {
    write("0003_bad.sql", "CREATE TABLE half_done (id int); SELECT no_such_column FROM items;");
    await expect(migrate(url, dir)).rejects.toThrow(/0003_bad.sql failed/);
    expect(await tableExists("half_done")).toBe(false);
    expect(await tableExists("lines")).toBe(true);
  });

  it("refuses a file that was edited after it ran, but ignores line endings", async () => {
    write("0001_items.sql", "CREATE TABLE items (\n  id int PRIMARY KEY\n);");
    await migrate(url, dir);
    write("0001_items.sql", "CREATE TABLE items (\r\n  id int PRIMARY KEY\r\n);");
    expect(await migrate(url, dir)).toEqual([]);
    write("0001_items.sql", "CREATE TABLE items (id bigint PRIMARY KEY);");
    await expect(migrate(url, dir)).rejects.toThrow(/edited after it ran/);
  });

  it("refuses a pooled connection string", async () => {
    await expect(migrate(new URL("postgresql://u:p@ep-a-pooler.example.test/db"), dir)).rejects.toThrow(/direct/);
  });
});
