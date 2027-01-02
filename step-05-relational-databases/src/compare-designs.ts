import type { Client } from "pg";
import { z } from "zod";

// compare_designs answers one question twice: from the old flat spreadsheet and from the clean
// tables. staging.flat_sales has no org_id. It holds only our made-up sample, so every company may
// see it. Real customer data must never be loaded into it.

// How to group the sales for each question, in each design. Fixed text, never from the model.
const QUESTIONS = {
  revenue_by_city: { flat: "customer_city", tables: "c.city" },
  monthly_revenue: { flat: "to_char(order_date, 'YYYY-MM')", tables: "to_char(o.order_date, 'YYYY-MM')" },
  top_products: { flat: "product", tables: "p.name" },
} as const;
type QuestionName = keyof typeof QUESTIONS;
const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export const compareInput = z.object({
  question: z
    .enum(QUESTION_NAMES)
    .describe("revenue_by_city shows a real difference between the designs; the other two should match"),
});

export const compareOutput = z.object({
  question: z.enum(QUESTION_NAMES),
  companyData: z
    .enum(["same_as_sample", "different_sales", "no_sales"])
    .describe("How the company's own sales relate to the shared sample. Numbers are compared only when they are the same"),
  message: z.string(),
  currency: z.literal("PKR"),
  rows: z.array(
    z.object({
      name: z.string().describe("The city, month or product"),
      spreadsheet: z.number().describe("Revenue from the flat spreadsheet (shared sample data)"),
      tables: z.number().nullable().describe("Revenue from the company's own clean tables; null when not compared"),
      difference: z.number().nullable().describe("tables minus spreadsheet; null when not compared"),
    }),
  ),
  anomalies: z
    .object({
      update: z.object({
        explanation: z.string(),
        customers: z.array(
          z.object({ customer: z.string(), cities: z.array(z.object({ city: z.string(), orders: z.array(z.string()) })) }),
        ),
      }),
      insert: z.object({ explanation: z.string() }),
      delete: z.object({
        explanation: z.string(),
        orders: z.array(z.object({ order: z.string(), onlyCustomer: z.string().nullable(), onlyProducts: z.array(z.string()) })),
      }),
      listsInCells: z.object({ explanation: z.string(), rows: z.number(), example: z.string().nullable() }),
    })
    .describe("Problems in the flat spreadsheet (shared sample data, not the company's own)"),
});
export type Comparison = z.infer<typeof compareOutput>;

// The spreadsheet as one row per product. Splitting cells such as '2; 5' gives the flat design
// its best chance: added up as it is, the text would not even be a number.
const FLAT_LINES = `
  flat AS (
    SELECT f.order_no, f.order_date, f.customer_name, f.customer_email, f.customer_city,
           line.product, line.price::numeric(12, 2) AS price, line.quantity::integer AS quantity
    FROM staging.flat_sales AS f
    CROSS JOIN LATERAL unnest(
      string_to_array(f.product_name, '; '), string_to_array(f.unit_price, '; '), string_to_array(f.quantity, '; ')
    ) AS line (product, price, quantity)
  )`;

// The company's own sales ($1). Every join matches org_id as well as the ID.
const COMPANY_SALES = `
  FROM orders AS o
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
  WHERE o.org_id = $1`;

// Same sales means the same lines, in both directions. City is left out on purpose: the two
// designs store it differently, and that is the very thing to compare. ALL counts repeats.
const COMPANY_DATA_SQL = `
  WITH ${FLAT_LINES},
  sample AS (SELECT order_no, order_date, customer_email, product, price, quantity FROM flat),
  company AS (SELECT o.order_no, o.order_date, c.email, p.name, i.unit_price, i.quantity ${COMPANY_SALES})
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM company) THEN 'no_sales'
    WHEN EXISTS (SELECT * FROM sample EXCEPT ALL SELECT * FROM company)
      OR EXISTS (SELECT * FROM company EXCEPT ALL SELECT * FROM sample) THEN 'different_sales'
    ELSE 'same_as_sample'
  END AS company_data`;

const flatTotals = (question: QuestionName) => `
  flat_totals AS (
    SELECT ${QUESTIONS[question].flat} AS name, sum(price * quantity) AS revenue FROM flat GROUP BY 1
  )`;
const order = (question: QuestionName) => (question === "monthly_revenue" ? "name" : "spreadsheet DESC, name");

const sampleSql = (question: QuestionName) => `
  WITH ${FLAT_LINES}, ${flatTotals(question)}
  SELECT name, revenue::float8 AS spreadsheet, NULL::float8 AS tables, NULL::float8 AS difference
  FROM flat_totals ORDER BY ${order(question)}`;

// FULL JOIN keeps a name that only one of the designs has.
const bothSql = (question: QuestionName) => `
  WITH ${FLAT_LINES}, ${flatTotals(question)},
  table_totals AS (
    SELECT ${QUESTIONS[question].tables} AS name, sum(i.unit_price * i.quantity) AS revenue ${COMPANY_SALES} GROUP BY 1
  )
  SELECT name, coalesce(f.revenue, 0)::float8 AS spreadsheet, coalesce(t.revenue, 0)::float8 AS tables,
         (coalesce(t.revenue, 0) - coalesce(f.revenue, 0))::float8 AS difference
  FROM flat_totals AS f FULL JOIN table_totals AS t USING (name)
  ORDER BY ${order(question)}`;

// Customers the spreadsheet puts in more than one city, with the latest city first.
const UPDATE_SQL = `
  WITH cities AS (
    SELECT customer_email, min(customer_name) AS customer, customer_city AS city,
           array_agg(DISTINCT order_no ORDER BY order_no) AS orders, max(order_date) AS latest,
           count(*) OVER (PARTITION BY customer_email) AS city_count
    FROM staging.flat_sales GROUP BY customer_email, customer_city
  )
  SELECT min(customer) AS customer,
         jsonb_agg(jsonb_build_object('city', city, 'orders', orders) ORDER BY latest DESC, city) AS cities
  FROM cities WHERE city_count > 1 GROUP BY customer_email ORDER BY 1`;

// Orders that are the only place a customer or a product is written down.
const DELETE_SQL = `
  WITH ${FLAT_LINES},
  once AS (
    SELECT min(order_no) AS order_no, min(customer_name) AS customer, NULL::text AS product
    FROM flat GROUP BY customer_email HAVING count(DISTINCT order_no) = 1
    UNION ALL
    SELECT min(order_no), NULL, product FROM flat GROUP BY product HAVING count(DISTINCT order_no) = 1
  )
  SELECT order_no AS "order", min(customer) AS "onlyCustomer",
         coalesce(array_agg(product ORDER BY product) FILTER (WHERE product IS NOT NULL), '{}') AS "onlyProducts"
  FROM once GROUP BY order_no ORDER BY order_no`;

const LISTS_SQL = `
  SELECT count(*)::int AS rows, (array_agg(order_no || ': ' || product_name ORDER BY row_no))[1] AS example
  FROM staging.flat_sales WHERE product_name LIKE '%; %'`;

/** Compares the designs for one company. orgId must come from the verified token. */
export async function compareDesigns(db: Client, orgId: string, question: QuestionName): Promise<Comparison> {
  const { company_data: companyData } = (
    await db.query<{ company_data: Comparison["companyData"] }>(COMPANY_DATA_SQL, [orgId])
  ).rows[0]!;

  let rows: Comparison["rows"] = [];
  if (companyData === "same_as_sample") rows = (await db.query(bothSql(question), [orgId])).rows;
  if (companyData === "different_sales") rows = (await db.query(sampleSql(question))).rows;

  return {
    question,
    companyData,
    message: message(companyData, rows),
    currency: "PKR",
    rows,
    anomalies: await readAnomalies(db),
  };
}

function message(companyData: Comparison["companyData"], rows: Comparison["rows"]): string {
  if (companyData === "no_sales") {
    return "Your company has no sales yet, so there is nothing to compare. The problems below are from our shared sample spreadsheet.";
  }
  if (companyData === "different_sales") {
    return (
      "Your company's sales are not the same as our shared sample spreadsheet, so comparing the numbers would be unfair. " +
      "The rows and problems below are from the sample only, not from your company."
    );
  }
  const different = rows.filter((row) => row.difference !== 0).length;
  const result = different
    ? `The designs disagree on ${different} of ${rows.length} rows, although both hold the same sales.`
    : "Both designs give the same answer here.";
  return `${result} The spreadsheet needed its lists split into separate products first.`;
}

async function readAnomalies(db: Client): Promise<Comparison["anomalies"]> {
  const customers = (await db.query(UPDATE_SQL)).rows;
  const orders = (await db.query(DELETE_SQL)).rows;
  const lists = (await db.query<{ rows: number; example: string | null }>(LISTS_SQL)).rows[0]!;
  return {
    update: {
      explanation:
        "The spreadsheet repeats a customer's city on every row, so changing only some rows leaves one customer in two cities. " +
        "The clean tables store the city once, in customers. We kept the city from each customer's latest order.",
      customers,
    },
    insert: {
      explanation:
        "Every spreadsheet row needs an order number, so a new customer can't be saved before their first order. " +
        "The clean tables can save a customer with no orders.",
    },
    delete: {
      explanation:
        "Some customers and products are written down in only one order, so deleting that order from the spreadsheet loses them too. " +
        "In the clean tables they have rows of their own, which stay.",
      orders,
    },
    listsInCells: {
      explanation: "Some cells hold several products, prices and quantities as text, so they can't be added up until they are split.",
      ...lists,
    },
  };
}

/** The same comparison as short text, for apps that show the model only the text part of a result. */
export function comparisonText({ message, rows, anomalies }: Comparison): string {
  const { update, insert, listsInCells } = anomalies;
  return [
    message,
    ...rows.map((r) =>
      r.tables === null
        ? `- ${r.name}: sample spreadsheet ${r.spreadsheet}`
        : `- ${r.name}: spreadsheet ${r.spreadsheet}, clean tables ${r.tables}, difference ${r.difference}`,
    ),
    "Problems in the sample spreadsheet:",
    `- Update: ${update.explanation}`,
    ...update.customers.map((c) => `  ${c.customer}: ${c.cities.map((x) => `${x.city} (${x.orders.join(", ")})`).join("; ")}`),
    `- Insert: ${insert.explanation}`,
    `- Delete: ${anomalies.delete.explanation}`,
    ...anomalies.delete.orders.map(
      (o) => `  ${o.order} is the only order with: ${[o.onlyCustomer, ...o.onlyProducts].filter(Boolean).join(", ")}`,
    ),
    `- Lists in cells: ${listsInCells.explanation} Rows like this: ${listsInCells.rows}. Example: ${listsInCells.example ?? "none"}`,
  ].join("\n");
}
