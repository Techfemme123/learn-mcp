import { beforeAll, describe, expect, it } from "vitest";
import { readSalesSchema, type SalesSchema } from "../src/sales-schema";
import { callAs, createUser, post, readRpc, tokenFor, type ToolResult } from "./helpers";

// describe_schema, called through /mcp with a real token, against this run's own Postgres database.

describe("describe_schema", () => {
  let token: string;
  let result: ToolResult;
  let tables: SalesSchema["tables"];
  const table = (name: string) => tables.find((t) => t.name === name)!;

  beforeAll(async () => {
    // A new company with no sales: the design must be the same for everybody.
    token = await tokenFor(await createUser());
    result = await callAs(token, "describe_schema");
    tables = result.structuredContent?.tables;
  }, 30_000);

  it("shows exactly the five sales tables, and no internal ones", () => {
    expect(result.isError).toBeFalsy();
    expect(tables.map((t) => t.name)).toEqual(["customers", "categories", "products", "orders", "order_items"]);
    expect(JSON.stringify(result)).not.toMatch(/schema_migrations|staging|flat_sales/);
  });

  it("shows columns with their types and notes", () => {
    expect(table("order_items").columns.map((c) => [c.name, c.type])).toEqual([
      ["org_id", "text"],
      ["order_id", "bigint"],
      ["product_id", "bigint"],
      ["unit_price", "numeric(12,2)"],
      ["quantity", "integer"],
    ]);
    expect(table("customers").columns.find((c) => c.name === "customer_id")).toMatchObject({ required: true, generated: true });
    expect(table("products").columns.find((c) => c.name === "price")?.note).toContain("catalog price");
  });

  it("shows the keys, with the company in every one", () => {
    expect(table("order_items").primaryKey).toEqual(["org_id", "order_id", "product_id"]);
    expect(table("order_items").foreignKeys).toEqual(
      expect.arrayContaining([
        { columns: ["org_id", "order_id"], referencesTable: "orders", referencesColumns: ["org_id", "order_id"] },
        { columns: ["org_id", "product_id"], referencesTable: "products", referencesColumns: ["org_id", "product_id"] },
      ]),
    );
    expect(table("customers").unique).toEqual([["org_id", "email"]]);
    for (const t of tables) {
      for (const key of [t.primaryKey, ...t.unique, ...t.foreignKeys.map((f) => f.columns)]) expect(key[0]).toBe("org_id");
    }
  });

  it("shows the rules that refuse bad values", () => {
    expect(table("order_items").checks.join(" ")).toContain("quantity > 0");
  });

  it("returns no rows from any company, in the text or the data", () => {
    // org_demo's sales are in this database, so a leak of rows would show one of these.
    expect(JSON.stringify(result)).not.toMatch(/org_demo|Clifton|SO-1/);
    expect(result.content[0]?.text).toContain("Primary key: (org_id, order_id, product_id)");
  });

  it("is listed as read-only and takes no input", async () => {
    const { tools } = (await readRpc(await post("tools/list", {}, token))).result;
    const tool = tools.find((t: { name: string }) => t.name === "describe_schema");
    expect(tool.annotations.readOnlyHint).toBe(true);
    expect(tool.inputSchema.properties ?? {}).toEqual({});
  });
});

it("reports missing tables instead of describing an empty design", async () => {
  // A stand-in for a database whose migrations haven't run: its catalog has none of the tables.
  const emptyDb = { query: async () => ({ rows: [] }) } as unknown as Parameters<typeof readSalesSchema>[0];
  expect(await readSalesSchema(emptyDb)).toBeNull();
});
