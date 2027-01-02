import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-company";
import { addMember, callAs, createUser, post, readRpc, tokenFor, type ToolResult } from "./helpers";
import { addSales, runSql, type Sales } from "./sales-fixture";

// compare_designs, called through /mcp with real tokens, against this run's own Postgres database.
// The expected numbers were worked out from 0001_flat_sales.sql itself, not with the tool's queries.

const TOOL = "compare_designs";
const SLOW = 60_000;
const QUESTIONS = ["revenue_by_city", "monthly_revenue", "top_products"];

// A company whose sales have nothing to do with the sample.
const OTHER_SALES: Sales = {
  customers: [{ name: "Secret Buyer", email: "secret@b.example", city: "Gwadar" }],
  products: [{ name: "Hidden Lamp", category: "Lights", price: 7777 }],
  orders: [{ no: "SO-1001", date: "2026-02-10", email: "secret@b.example", items: [["Hidden Lamp", 7777, 1]] }],
};

describe(TOOL, () => {
  let sampleToken: string; // in org_demo, whose sales are the sample
  let otherToken: string;
  let emptyToken: string;
  let otherOrg: string;
  const compare = (token: string, question: string, extra = {}) => callAs(token, TOOL, { question, ...extra });
  const rowsOf = (result: ToolResult) => result.structuredContent.rows as Record<string, number | string | null>[];

  beforeAll(async () => {
    const [demo, other, empty] = [await createUser(), await createUser(), await createUser()];
    await env.DB.prepare('INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)')
      .bind("org_demo", "Demo", "org-demo", new Date().toISOString())
      .run();
    await addMember("org_demo", demo.userId, "member");
    sampleToken = await tokenFor({ userId: demo.userId, orgId: "org_demo" });
    otherOrg = other.orgId;
    otherToken = await tokenFor(other);
    emptyToken = await tokenFor(empty);
    await addSales(otherOrg, OTHER_SALES);
  }, SLOW);

  it("shows that SO-1032 moves from Hyderabad to Karachi, and nothing else changes", async () => {
    const result = await compare(sampleToken, "revenue_by_city");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.companyData).toBe("same_as_sample");
    expect(rowsOf(result)).toHaveLength(11);
    expect(rowsOf(result).filter((row) => row.difference !== 0)).toEqual([
      { name: "Hyderabad", spreadsheet: 80_980, tables: 30_660, difference: -50_320 },
      { name: "Karachi", spreadsheet: 60_775, tables: 111_095, difference: 50_320 },
    ]);
  }, SLOW);

  it("gives the same months and products in both designs, with the known total", async () => {
    const results = await Promise.all([compare(sampleToken, "monthly_revenue"), compare(sampleToken, "top_products")]);
    expect(results.map((r) => rowsOf(r).length)).toEqual([12, 15]);
    for (const result of results) {
      for (const row of rowsOf(result)) expect(row.difference).toBe(0);
      for (const side of ["spreadsheet", "tables"]) {
        expect(rowsOf(result).reduce((sum, row) => sum + (row[side] as number), 0)).toBe(1_916_285);
      }
    }
    expect(rowsOf(results[0]!)[0]).toMatchObject({ name: "2026-01", spreadsheet: 118_830 });
    expect(rowsOf(results[1]!)[0]).toMatchObject({ name: "A4 Paper Ream", spreadsheet: 491_550 });
  }, SLOW);

  it("finds each anomaly in the spreadsheet", async () => {
    const { anomalies } = (await compare(sampleToken, "revenue_by_city")).structuredContent;
    expect(anomalies.update.customers).toEqual([
      {
        customer: "Clifton Office Mart",
        cities: [
          { city: "Karachi", orders: ["SO-1023", "SO-1044", "SO-1048"] },
          { city: "Hyderabad", orders: ["SO-1032"] },
        ],
      },
    ]);
    expect(anomalies.insert.explanation).toContain("before their first order");
    expect(anomalies.delete.orders).toEqual([
      { order: "SO-1034", onlyCustomer: "Bahawalpur Mini Mart", onlyProducts: ["Barcode Scanner"] },
    ]);
    expect(anomalies.listsInCells).toMatchObject({ rows: 4, example: "SO-1009: Blue Ballpoint Box; Sticky Notes Pack" });
  }, SLOW);

  it("doesn't compare numbers for a company with different sales", async () => {
    const result = await compare(otherToken, "revenue_by_city");
    expect(result.structuredContent.companyData).toBe("different_sales");
    expect(result.content[0]?.text).toContain("from the sample only");
    expect(rowsOf(result)).toHaveLength(11);
    for (const row of rowsOf(result)) expect(row).toMatchObject({ tables: null, difference: null });
  }, SLOW);

  it("says so when the company has no sales, and still shows the anomalies", async () => {
    const result = await compare(emptyToken, "revenue_by_city");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ companyData: "no_sales", rows: [] });
    expect(result.content[0]?.text).toContain("Your company has no sales yet, so there is nothing to compare");
    expect(result.structuredContent.anomalies.update.customers).toHaveLength(1);
  }, SLOW);

  it("stops comparing as soon as one sale differs from the sample", async () => {
    // The real seed script copies the sample into a new company, then one quantity changes.
    const user = await createUser();
    const token = await tokenFor(user);
    const sample = (await callAs(sampleToken, "answer_business_question", { question: "largest_orders", limit: 1 })).structuredContent.rows[0];
    await seedCompany(new URL(env.DATABASE_URL), user.orgId);
    expect((await compare(token, "monthly_revenue")).structuredContent.companyData).toBe("same_as_sample");
    await runSql([
      [
        `UPDATE order_items SET quantity = quantity + 1
         WHERE org_id = $1 AND order_id = (SELECT order_id FROM orders WHERE org_id = $1 AND order_no = $2)`,
        [user.orgId, sample.order_no],
      ],
    ]);
    expect((await compare(token, "monthly_revenue")).structuredContent.companyData).toBe("different_sales");
  }, SLOW);

  it("never shows one company another company's sales, even if its ID is sent as an input", async () => {
    const results = await Promise.all(
      [sampleToken, emptyToken].flatMap((token) => QUESTIONS.map((q) => compare(token, q, { org_id: otherOrg, orgId: otherOrg }))),
    );
    expect(results.map((r) => r.structuredContent.companyData)).toEqual([
      ...QUESTIONS.map(() => "same_as_sample"),
      ...QUESTIONS.map(() => "no_sales"),
    ]);
    expect(JSON.stringify(results)).not.toMatch(/Secret|Hidden Lamp|Gwadar|7777/);
  }, SLOW);

  it("refuses an unknown question", async () => {
    expect((await compare(sampleToken, "SELECT * FROM orders")).isError).toBe(true);
  });

  it("leaves a server with five read-only tools, and no notes tools", async () => {
    const { tools } = (await readRpc(await post("tools/list", {}, sampleToken))).result;
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "get_current_user",
      "list_company_members",
    ]);
    for (const tool of tools) expect(tool.annotations.readOnlyHint, tool.name).toBe(true);
  });
});
