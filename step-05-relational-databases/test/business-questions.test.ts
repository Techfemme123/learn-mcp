import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addMember, callAs, createUser, post, readRpc, tokenFor, type ToolResult } from "./helpers";
import { addSales, runSql, type Sales } from "./sales-fixture";

// answer_business_question, called through /mcp with real tokens, against this run's own Postgres database.

// Company A. Small enough to check by hand: four orders worth 300, 200, 450 and 50, so 1,000 in all.
const SALES_A: Sales = {
  customers: [
    { name: "Ali Shop", email: "ali@a.example", city: "Lahore" },
    { name: "Bina Store", email: "bina@a.example", city: "Karachi" },
    { name: "Cara Books", email: "cara@a.example", city: "Lahore" },
    { name: "Dana Mart", email: "dana@a.example", city: "Quetta" }, // never ordered
  ],
  products: [
    { name: "Ream", category: "Paper", price: 150 },
    { name: "Pad", category: "Paper", price: 50 },
    { name: "Pen", category: "Pens", price: 10 },
    { name: "Ruler", category: "Pens", price: 30 }, // never sold
  ],
  orders: [
    { no: "A-1", date: "2026-01-10", email: "ali@a.example", items: [["Ream", 100, 2], ["Pen", 10, 10]] },
    { no: "A-2", date: "2026-01-31", email: "bina@a.example", items: [["Pad", 50, 4]] },
    { no: "A-3", date: "2026-03-01", email: "ali@a.example", items: [["Ream", 150, 3]] },
    { no: "A-4", date: "2026-03-15", email: "cara@a.example", items: [["Pen", 10, 5]] },
  ],
};
// Company B uses the same order number, product and category names on purpose, so a query that
// forgot the company would mix the two.
const SALES_B: Sales = {
  customers: [{ name: "Secret Buyer", email: "secret@b.example", city: "Multan" }],
  products: [{ name: "Ream", category: "Paper", price: 7777 }],
  orders: [{ no: "A-1", date: "2026-02-10", email: "secret@b.example", items: [["Ream", 7777, 1]] }],
};

// Each question with its required inputs, and the answer for company A worked out by hand.
const EXPECTED_A: [args: Record<string, unknown>, rows: Record<string, unknown>[]][] = [
  [
    { question: "monthly_revenue" },
    [
      { month: "2026-01", orders: 2, revenue: 500 },
      { month: "2026-02", orders: 0, revenue: 0 },
      { month: "2026-03", orders: 2, revenue: 500 },
    ],
  ],
  [
    { question: "top_products" },
    [
      { product: "Ream", category: "Paper", units_sold: 5, revenue: 650 },
      { product: "Pad", category: "Paper", units_sold: 4, revenue: 200 },
      { product: "Pen", category: "Pens", units_sold: 15, revenue: 150 },
    ],
  ],
  [
    { question: "best_customers" },
    [
      { customer: "Ali Shop", email: "ali@a.example", city: "Lahore", orders: 2, revenue: 750 },
      { customer: "Bina Store", email: "bina@a.example", city: "Karachi", orders: 1, revenue: 200 },
      { customer: "Cara Books", email: "cara@a.example", city: "Lahore", orders: 1, revenue: 50 },
    ],
  ],
  [
    { question: "revenue_by_category" },
    [
      { category: "Paper", units_sold: 9, revenue: 850 },
      { category: "Pens", units_sold: 15, revenue: 150 },
    ],
  ],
  [
    { question: "revenue_by_city" },
    [
      { city: "Lahore", orders: 3, revenue: 800 },
      { city: "Karachi", orders: 1, revenue: 200 },
    ],
  ],
  [{ question: "average_order_value" }, [{ orders: 4, revenue: 1000, average_order_value: 250 }]],
  [
    { question: "largest_orders" },
    [
      { order_no: "A-3", order_date: "2026-03-01", customer: "Ali Shop", total: 450 },
      { order_no: "A-1", order_date: "2026-01-10", customer: "Ali Shop", total: 300 },
      { order_no: "A-2", order_date: "2026-01-31", customer: "Bina Store", total: 200 },
      { order_no: "A-4", order_date: "2026-03-15", customer: "Cara Books", total: 50 },
    ],
  ],
  [
    { question: "customer_orders", customer_email: "ALI@a.example" },
    [
      { order_no: "A-3", order_date: "2026-03-01", products: "3 x Ream", total: 450 },
      { order_no: "A-1", order_date: "2026-01-10", products: "10 x Pen, 2 x Ream", total: 300 },
    ],
  ],
  [
    { question: "product_price_history", product_name: "ream" },
    [
      { sale_price: 100, first_sold: "2026-01-10", last_sold: "2026-01-10", units_sold: 2, price_today: 150 },
      { sale_price: 150, first_sold: "2026-03-01", last_sold: "2026-03-01", units_sold: 3, price_today: 150 },
    ],
  ],
  [
    // Ali's last order was on this very day, so Ali isn't inactive.
    { question: "inactive_customers", since: "2026-03-01" },
    [
      { customer: "Dana Mart", email: "dana@a.example", city: "Quetta", last_order: null },
      { customer: "Bina Store", email: "bina@a.example", city: "Karachi", last_order: "2026-01-31" },
    ],
  ],
];

const TOOL = "answer_business_question";
const SLOW = 60_000;

describe(TOOL, () => {
  let orgB: string;
  let tokenA: string;
  let tokenB: string;
  let tokenEmpty: string;
  const ask = (token: string, args: Record<string, unknown>) => callAs(token, TOOL, args);

  beforeAll(async () => {
    const [a, b, empty] = [await createUser(), await createUser(), await createUser()];
    orgB = b.orgId;
    [tokenA, tokenB, tokenEmpty] = [await tokenFor(a), await tokenFor(b), await tokenFor(empty)];
    await Promise.all([addSales(a.orgId, SALES_A), addSales(b.orgId, SALES_B)]);
  }, SLOW);

  it.each(EXPECTED_A)("answers %o correctly", async (args, rows) => {
    const result = await ask(tokenA, args);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ status: "ok", currency: "PKR", hasMore: false });
    expect(result.structuredContent.rows).toEqual(rows);
  }, SLOW);

  it("never shows one company another company's sales, in any of the ten questions", async () => {
    const askAll = (token: string) => Promise.all(EXPECTED_A.map(([args]) => ask(token, args)));
    const [answersA, answersB] = await Promise.all([askAll(tokenA), askAll(tokenB)]);
    expect(answersA).toHaveLength(10);
    expect(JSON.stringify(answersA)).not.toMatch(/Secret|b\.example|Multan|7777/);
    expect(JSON.stringify(answersB)).not.toMatch(/Ali Shop|Bina|Cara|Dana|Lahore|Karachi|Quetta|A-[234]/);
    expect(answersB[0]!.structuredContent.rows).toEqual([{ month: "2026-02", orders: 1, revenue: 7777 }]);
  }, SLOW);

  it("says another company's customer is not found, exactly as for one that doesn't exist", async () => {
    const [theirs, nobody] = await Promise.all([
      ask(tokenA, { question: "customer_orders", customer_email: "secret@b.example" }),
      ask(tokenA, { question: "customer_orders", customer_email: "nobody@nowhere.example" }),
    ]);
    expect(theirs.structuredContent).toMatchObject({ status: "not_found", rows: [] });
    expect(theirs).toEqual(nobody);
  }, SLOW);

  it("ignores a company ID sent as an input", async () => {
    const result = await ask(tokenA, { question: "average_order_value", org_id: orgB, orgId: orgB });
    expect(result.structuredContent.rows).toEqual([{ orders: 4, revenue: 1000, average_order_value: 250 }]);
  }, SLOW);

  it("includes both end dates, and says when there are more rows", async () => {
    const [dates, first] = await Promise.all([
      ask(tokenA, { question: "average_order_value", from: "2026-01-31", to: "2026-03-01" }),
      ask(tokenA, { question: "top_products", limit: 1 }),
    ]);
    expect(dates.structuredContent.rows).toEqual([{ orders: 2, revenue: 650, average_order_value: 325 }]);
    expect(first.structuredContent.rows).toHaveLength(1);
    expect(first.structuredContent.hasMore).toBe(true);
  }, SLOW);

  it("explains each kind of empty answer", async () => {
    const cases: [token: string, args: Record<string, unknown>, status: string, message: string][] = [
      [tokenEmpty, { question: "monthly_revenue" }, "no_sales_yet", "no sales yet"],
      [tokenEmpty, { question: "average_order_value" }, "no_sales_yet", "no sales yet"],
      [tokenEmpty, { question: "inactive_customers", since: "2026-03-01" }, "no_sales_yet", "no sales yet"],
      [tokenA, { question: "top_products", from: "2027-01-01" }, "no_match", "from 2026-01-10 to 2026-03-15"],
      [tokenA, { question: "average_order_value", from: "2027-01-01" }, "no_match", "no sales"],
      [tokenA, { question: "customer_orders", customer_email: "dana@a.example" }, "no_match", "This customer has no orders"],
      [tokenA, { question: "product_price_history", product_name: "Ruler" }, "no_match", "Rs 30.00"],
      [tokenA, { question: "product_price_history", product_name: "Nothing" }, "not_found", "no product with that name"],
      // Everyone in company B has ordered since this date.
      [tokenB, { question: "inactive_customers", since: "2026-01-01" }, "no_match", "Every customer has ordered"],
    ];
    await Promise.all(
      cases.map(async ([token, args, status, message]) => {
        const result = await ask(token, args);
        expect(result.isError, JSON.stringify(args)).toBeFalsy();
        expect(result.structuredContent, JSON.stringify(args)).toMatchObject({ status, rows: [] });
        expect(result.content[0]?.text).toContain(message);
      }),
    );
  }, SLOW);

  it("refuses inputs that don't fit the question, and says what to fix", async () => {
    const cases: [args: Record<string, unknown>, message: string][] = [
      [{ question: "customer_orders" }, "needs customer_email"],
      [{ question: "monthly_revenue", limit: 5 }, "doesn't use limit"],
      [{ question: "top_products", from: "2026-03-01", to: "2026-01-01" }, "from is after to"],
      [{ question: "top_products", from: "2026-02-30" }, "from"],
      [{ question: "top_products", limit: 51 }, "limit"],
      [{ question: "delete_everything" }, "question"],
      [{ question: "SELECT * FROM orders" }, "question"],
    ];
    for (const [args, message] of cases) {
      const result = await ask(tokenA, args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(result.content[0]?.text).toContain(message);
    }
  }, SLOW);

  it("treats SQL in a name as plain text", async () => {
    const result = await ask(tokenA, { question: "product_price_history", product_name: "x' OR '1'='1" });
    expect(result.structuredContent).toMatchObject({ status: "not_found", rows: [] });
  }, SLOW);

  it("matches the known total for the whole sample", async () => {
    // A user in org_demo, the company that holds the sample sales.
    const user = await createUser();
    await env.DB.prepare('INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)')
      .bind("org_demo", "Demo", "org-demo", new Date().toISOString())
      .run();
    await addMember("org_demo", user.userId, "member");
    const token = await tokenFor({ userId: user.userId, orgId: "org_demo" });
    const [months, products] = await Promise.all([
      ask(token, { question: "monthly_revenue" }),
      ask(token, { question: "top_products", limit: 50 }),
    ]);
    const total = (result: ToolResult, key: string) =>
      result.structuredContent.rows.reduce((sum: number, row: Record<string, number>) => sum + row[key]!, 0);
    expect(months.structuredContent.rows).toHaveLength(12);
    expect(total(months, "revenue")).toBe(1_916_285);
    expect(total(products, "revenue")).toBe(1_916_285);
    expect(total(products, "units_sold")).toBe(4_588);
  }, SLOW);

  it("keeps past revenue the same when the catalog price changes", async () => {
    // A company of its own, so the change can't affect another test.
    const user = await createUser();
    const token = await tokenFor(user);
    await addSales(user.orgId, SALES_A);
    await runSql([["UPDATE products SET price = 999 WHERE org_id = $1 AND name = 'Ream'", [user.orgId]]]);
    const [products, history] = await Promise.all([
      ask(token, { question: "top_products", limit: 1 }),
      ask(token, { question: "product_price_history", product_name: "Ream" }),
    ]);
    expect(products.structuredContent.rows[0]).toMatchObject({ product: "Ream", revenue: 650 });
    expect(history.structuredContent.rows.map((r: { price_today: number }) => r.price_today)).toEqual([999, 999]);
  }, SLOW);

  it("is listed as read-only, with no input for a company or for SQL", async () => {
    const { tools } = (await readRpc(await post("tools/list", {}, tokenA))).result;
    const tool = tools.find((t: { name: string }) => t.name === TOOL);
    expect(tool.annotations.readOnlyHint).toBe(true);
    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(
      ["customer_email", "from", "limit", "product_name", "question", "since", "to"],
    );
    expect(tool.inputSchema.properties.question.enum).toHaveLength(10);
  });

  describe("when the database fails", () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
      ["describe_schema", {}],
      [TOOL, { question: "monthly_revenue" }],
      ["compare_designs", { question: "revenue_by_city" }],
    ])("%s gives a safe message, and logs only the error's code", async (name, args) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const raw = Object.assign(new Error("password failed for user owner at private-host"), { code: "XX000" });
      vi.spyOn(Client.prototype, "query").mockImplementation(() => Promise.reject(raw));
      const result = await callAs(tokenA, name, args);
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("can't answer right now");
      expect(JSON.stringify([result, log.mock.calls])).not.toMatch(/private-host|owner/);
      expect(log).toHaveBeenCalledWith(`${name} failed:`, "XX000");
    }, SLOW);
  });
});
