import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "../../scripts/migrate.ts";
import { connect } from "../../scripts/neon.ts";
import { seedCompany } from "../../scripts/seed-company.ts";
import { createTestDatabase, dropTestDatabase, newTestDatabaseName, readTestBranch, withDatabase } from "./test-database.ts";

// The seed script against real Postgres, in a database of its own, with the real migrations.
// Each test seeds a different made-up company, so the tests don't depend on each other.

describe("seedCompany", () => {
  const branch = readTestBranch();
  const name = newTestDatabaseName();
  const url = withDatabase(branch, name);
  let admin: Client;
  let db: Client;

  /** A company's whole sales history without its IDs, so a copy can be compared with the original. */
  const sales = async (orgId: string) =>
    (
      await db.query(
        `SELECT o.order_no, o.order_date::text, c.name AS customer, c.email, c.city,
                p.name AS product, p.price, g.name AS category, i.unit_price, i.quantity
         FROM order_items AS i
         JOIN orders AS o ON o.org_id = i.org_id AND o.order_id = i.order_id
         JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
         JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
         JOIN categories AS g ON g.org_id = p.org_id AND g.category_id = p.category_id
         WHERE i.org_id = $1
         ORDER BY o.order_no, p.name`,
        [orgId],
      )
    ).rows;

  const totals = async (orgId: string) =>
    (await db.query("SELECT count(*)::int AS lines, sum(unit_price * quantity) AS total FROM order_items WHERE org_id = $1", [orgId])).rows[0];

  /** Every row of a company in every table, IDs included, to prove that nothing changed. */
  const everything = async (orgId: string) => {
    const tables: Record<string, unknown[]> = {};
    for (const table of ["customers", "categories", "products", "orders", "order_items"]) {
      tables[table] = (await db.query(`SELECT t::text AS row FROM ${table} AS t WHERE org_id = $1 ORDER BY 1`, [orgId])).rows;
    }
    return tables;
  };

  beforeAll(async () => {
    admin = await connect(branch);
    await createTestDatabase(admin, name);
    await migrate(url);
    db = await connect(url);
  }, 60_000);
  afterAll(async () => {
    await db?.end();
    await dropTestDatabase(admin, name);
    await admin.end();
  }, 60_000);

  it("copies every sale and leaves org_demo unchanged", async () => {
    const demoBefore = await everything("org_demo");
    const copied = await seedCompany(url, "org_copy");

    expect(await totals("org_copy")).toEqual(await totals("org_demo"));
    expect(await sales("org_copy")).toEqual(await sales("org_demo"));
    expect(await everything("org_demo")).toEqual(demoBefore);
    for (const [table, rows] of Object.entries(demoBefore)) {
      expect(rows.length).toBeGreaterThan(0); // two empty companies would match too
      expect(copied).toHaveProperty(table, rows.length);
    }
  });

  it("refuses a second run and adds nothing", async () => {
    await seedCompany(url, "org_twice");
    const before = await everything("org_twice");
    await expect(seedCompany(url, "org_twice")).rejects.toThrow(/already has data/);
    expect(await everything("org_twice")).toEqual(before);
  });

  it("copies once when two runs start together", async () => {
    const runs = await Promise.allSettled([seedCompany(url, "org_race"), seedCompany(url, "org_race")]);
    expect(runs.map((run) => run.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await totals("org_race")).toEqual(await totals("org_demo"));
  });

  it("refuses a company with data in only one table", async () => {
    await db.query("INSERT INTO categories (org_id, name) VALUES ('org_partial', 'Paper')");
    await expect(seedCompany(url, "org_partial")).rejects.toThrow(/already has data in categories/);
    expect((await everything("org_partial")).customers).toEqual([]);
  });

  it.each(["", "  ", " org_demo"])("refuses the org_id '%s'", async (orgId) => {
    await expect(seedCompany(url, orgId)).rejects.toThrow(/can't be empty or contain spaces/);
  });

  it("refuses org_demo", async () => {
    await expect(seedCompany(url, "org_demo")).rejects.toThrow(/is the company being copied/);
  });
});
