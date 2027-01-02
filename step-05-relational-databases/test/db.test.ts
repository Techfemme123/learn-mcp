import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("the connection log", () => {
  // The socket reports a close a moment after withReadOnlyDb returns.
  const waitForClose = () => new Promise((resolve) => setTimeout(resolve, 1500));
  const watchLog = () => vi.spyOn(console, "error").mockImplementation(() => {});
  afterEach(() => vi.restoreAllMocks());

  it("stays quiet when a query ends normally", async () => {
    const log = watchLog();
    await withReadOnlyDb((db) => db.query("SELECT 1"));
    await waitForClose();
    expect(log).not.toHaveBeenCalled();
  }, 30_000);

  it("reports a connection that drops during a query, once", async () => {
    const log = watchLog();
    const dropped = withReadOnlyDb(async (db) => {
      const { pid } = (await db.query("SELECT pg_backend_pid() AS pid")).rows[0];
      // Start a slow query, then have a second connection end this one while it runs.
      const slow = db.query("SELECT pg_sleep(4)");
      const end = withReadOnlyDb((other) => other.query("SELECT pg_terminate_backend($1)", [pid]));
      await Promise.all([slow, end]);
    });
    await expect(dropped).rejects.toMatchObject({ code: "57P01" }); // Postgres: ended by an administrator
    await waitForClose();
    expect(log.mock.calls).toEqual([["Postgres connection lost:", expect.any(String)]]);
  }, 30_000);
});
