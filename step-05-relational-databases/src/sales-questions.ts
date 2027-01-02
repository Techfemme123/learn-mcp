import type { Client } from "pg";
import { z } from "zod";

// The ten questions answer_business_question can answer. Each has one fixed query written here.
// The model picks a question and gives values for it. It never writes SQL.

// Every sales question starts from these rows: one per product in an order.
// $1 is the company, $2 and $3 the dates (null means no limit) and $4 the most rows to return.
// Every join matches org_id as well as the ID, so a row can't pick up another company's details.
const SALES = `
  FROM orders AS o
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
  JOIN categories AS g ON g.org_id = p.org_id AND g.category_id = p.category_id
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)`;

// The price paid on the day, never today's catalog price. float8 makes pg return a number.
const REVENUE = "sum(i.unit_price * i.quantity)::float8";
const UNITS = "sum(i.quantity)::float8";
const ORDERS = "count(DISTINCT o.order_id)::int";

type InputName = "from" | "to" | "limit" | "customer_email" | "product_name" | "since";
type Question = { ask: string; required?: InputName[]; optional?: InputName[]; sql: string };

const QUESTIONS = {
  monthly_revenue: {
    ask: "How much did we sell each month? Months without sales show 0.",
    optional: ["from", "to"],
    sql: `
      WITH sales AS (
        SELECT date_trunc('month', o.order_date::timestamp) AS month, o.order_id, i.unit_price * i.quantity AS amount
        ${SALES}
      ), months AS (
        SELECT generate_series(min(month), max(month), interval '1 month') AS month FROM sales
      )
      SELECT to_char(m.month, 'YYYY-MM') AS month, count(DISTINCT s.order_id)::int AS orders,
             coalesce(sum(s.amount), 0)::float8 AS revenue
      FROM months AS m
      LEFT JOIN sales AS s ON s.month = m.month
      GROUP BY m.month ORDER BY m.month LIMIT $4`,
  },
  top_products: {
    ask: "Which products earned the most?",
    optional: ["from", "to", "limit"],
    sql: `
      SELECT p.name AS product, g.name AS category, ${UNITS} AS units_sold, ${REVENUE} AS revenue
      ${SALES}
      GROUP BY p.product_id, p.name, g.name ORDER BY revenue DESC, p.name LIMIT $4`,
  },
  best_customers: {
    ask: "Which customers spent the most?",
    optional: ["from", "to", "limit"],
    sql: `
      SELECT c.name AS customer, c.email, c.city, ${ORDERS} AS orders, ${REVENUE} AS revenue
      ${SALES}
      GROUP BY c.customer_id, c.name, c.email, c.city ORDER BY revenue DESC, c.email LIMIT $4`,
  },
  revenue_by_category: {
    ask: "How much did each product category earn?",
    optional: ["from", "to"],
    sql: `
      SELECT g.name AS category, ${UNITS} AS units_sold, ${REVENUE} AS revenue
      ${SALES}
      GROUP BY g.category_id, g.name ORDER BY revenue DESC, g.name LIMIT $4`,
  },
  revenue_by_city: {
    ask: "How much did each city earn? Uses the city each customer is in now.",
    optional: ["from", "to"],
    sql: `
      SELECT c.city, ${ORDERS} AS orders, ${REVENUE} AS revenue
      ${SALES}
      GROUP BY c.city ORDER BY revenue DESC, c.city LIMIT $4`,
  },
  average_order_value: {
    ask: "How much is a typical (average) order worth?",
    optional: ["from", "to"],
    // HAVING gives no row when there are no orders, because an average of nothing isn't 0.
    sql: `
      SELECT ${ORDERS} AS orders, ${REVENUE} AS revenue,
             round(sum(i.unit_price * i.quantity) / count(DISTINCT o.order_id), 2)::float8 AS average_order_value
      ${SALES}
      HAVING count(*) > 0 LIMIT $4`,
  },
  largest_orders: {
    ask: "Which orders were the biggest?",
    optional: ["from", "to", "limit"],
    sql: `
      SELECT o.order_no, o.order_date::text AS order_date, c.name AS customer, ${REVENUE} AS total
      ${SALES}
      GROUP BY o.order_id, o.order_no, o.order_date, c.name ORDER BY total DESC, o.order_no LIMIT $4`,
  },
  customer_orders: {
    ask: "What did one customer order? Newest first.",
    required: ["customer_email"],
    optional: ["from", "to", "limit"],
    sql: `
      SELECT o.order_no, o.order_date::text AS order_date,
             string_agg(i.quantity || ' x ' || p.name, ', ' ORDER BY p.name) AS products, ${REVENUE} AS total
      ${SALES} AND lower(c.email) = lower($5)
      GROUP BY o.order_id, o.order_no, o.order_date ORDER BY o.order_date DESC, o.order_no DESC LIMIT $4`,
  },
  product_price_history: {
    ask: "What prices did one product sell for, and what is its price today?",
    required: ["product_name"],
    sql: `
      SELECT i.unit_price::float8 AS sale_price, min(o.order_date)::text AS first_sold, max(o.order_date)::text AS last_sold,
             ${UNITS} AS units_sold, p.price::float8 AS price_today
      ${SALES} AND lower(p.name) = lower($5)
      GROUP BY p.product_id, p.price, i.unit_price ORDER BY min(o.order_date), i.unit_price LIMIT $4`,
  },
  inactive_customers: {
    ask: "Which customers haven't ordered on or after a date? Includes those who never ordered.",
    required: ["since"],
    optional: ["limit"],
    // This one starts from customers, not sales, so that a customer with no orders is included.
    sql: `
      SELECT c.name AS customer, c.email, c.city, max(o.order_date)::text AS last_order
      FROM customers AS c
      LEFT JOIN orders AS o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      WHERE c.org_id = $1
      GROUP BY c.customer_id, c.name, c.email, c.city
      HAVING max(o.order_date) IS NULL OR max(o.order_date) < $2::date
      ORDER BY max(o.order_date) NULLS FIRST, c.email LIMIT $3`,
  },
} satisfies Record<string, Question>;

type QuestionName = keyof typeof QUESTIONS;
const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

const DEFAULT_LIMIT = 10;
const MAX_ROWS = 100; // for questions without a limit input, so an answer always fits in a chat

const date = z.iso.date().refine((d) => d >= "1900-01-01", "Use a date from 1900 onwards");

export const questionInput = z.object({
  question: z.enum(QUESTION_NAMES).describe("Which question to answer"),
  from: date.optional().describe("First day to include, as YYYY-MM-DD"),
  to: date.optional().describe("Last day to include, as YYYY-MM-DD"),
  limit: z.number().int().min(1).max(50).optional().describe(`Most rows to return (${DEFAULT_LIMIT} if left out)`),
  customer_email: z.string().trim().min(1).max(200).optional().describe("The customer's full email, for customer_orders"),
  product_name: z.string().trim().min(1).max(200).optional().describe("The product's full name, for product_price_history"),
  since: date.optional().describe("For inactive_customers: list who hasn't ordered on or after this day, as YYYY-MM-DD"),
});
export type QuestionInput = z.infer<typeof questionInput>;

export const questionOutput = z.object({
  question: z.enum(QUESTION_NAMES),
  status: z
    .enum(["ok", "no_sales_yet", "no_match", "not_found"])
    .describe("ok, or why there are no rows: the company has no sales, none match, or the customer or product isn't there"),
  message: z.string(),
  currency: z.literal("PKR"),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
  hasMore: z.boolean().describe("True when there are more rows than were returned"),
});
export type Answer = z.infer<typeof questionOutput>;

/** One line per question, with its inputs, for the tool's description. */
export const questionList = QUESTION_NAMES.map((name) => {
  const { ask, required = [], optional = [] }: Question = QUESTIONS[name];
  const inputs = [...required.map((i) => `${i} (required)`), ...optional];
  return `- ${name}: ${ask} Inputs: ${inputs.join(", ")}.`;
}).join("\n");

/** What is wrong with the inputs for this question, in words the model can act on, or null. */
export function inputProblem(input: QuestionInput): string | null {
  const { question, ...values } = input;
  const { required = [], optional = [] }: Question = QUESTIONS[question];
  const given = (Object.keys(values) as InputName[]).filter((name) => values[name] !== undefined);

  const missing = required.filter((name) => !given.includes(name));
  if (missing.length) return `${question} needs ${missing.join(" and ")}.`;
  // Refused rather than ignored, so nobody believes a filter was used when it wasn't.
  const unused = given.filter((name) => !required.includes(name) && !optional.includes(name));
  if (unused.length) return `${question} doesn't use ${unused.join(" or ")}. Leave it out and try again.`;
  if (input.from && input.to && input.from > input.to) return "from is after to. Swap the two dates.";
  return null;
}

/** Answers one question for one company. orgId must come from the verified token. */
export async function answerQuestion(db: Client, orgId: string, input: QuestionInput): Promise<Answer> {
  const { question } = input;
  const { optional = [], sql }: Question = QUESTIONS[question];
  const limit = optional.includes("limit") ? (input.limit ?? DEFAULT_LIMIT) : MAX_ROWS;
  const name = input.customer_email ?? input.product_name;

  // One extra row tells us whether there are more.
  const params =
    question === "inactive_customers"
      ? [orgId, input.since, limit + 1]
      : [orgId, input.from ?? null, input.to ?? null, limit + 1, ...(name !== undefined ? [name] : [])];
  const found = (await db.query<Answer["rows"][number]>(sql, params)).rows;

  const rows = found.slice(0, limit);
  const hasMore = found.length > limit;
  const result = rows.length ? { status: "ok" as const, message: foundMessage(input, rows.length, hasMore) } : await explainEmpty(db, orgId, input);
  return { question, ...result, currency: "PKR", rows, hasMore };
}

function period({ from, to }: QuestionInput): string {
  if (from && to) return ` from ${from} to ${to}`;
  if (from) return ` from ${from} onwards`;
  return to ? ` up to ${to}` : "";
}

function foundMessage(input: QuestionInput, count: number, hasMore: boolean): string {
  const more = hasMore ? " There are more: raise limit or choose narrower dates, if this question has them." : "";
  return `${input.question}${period(input)}: ${count} ${count === 1 ? "row" : "rows"}. Money is in Pakistani rupees.${more}`;
}

// An empty list alone could mean several things, so say which one it is.
async function explainEmpty(db: Client, orgId: string, input: QuestionInput): Promise<Pick<Answer, "status" | "message">> {
  const { first, last } = (
    await db.query<{ first: string | null; last: string | null }>(
      "SELECT min(order_date)::text AS first, max(order_date)::text AS last FROM orders WHERE org_id = $1",
      [orgId],
    )
  ).rows[0]!;

  if (input.product_name !== undefined) {
    const product = (
      await db.query<{ price: string }>("SELECT price::text FROM products WHERE org_id = $1 AND lower(name) = lower($2)", [
        orgId,
        input.product_name,
      ])
    ).rows[0];
    if (product) return { status: "no_match", message: `This product hasn't been sold yet. Its price today is Rs ${product.price}.` };
  }
  if (!first) return { status: "no_sales_yet", message: "Your company has no sales yet." };

  // The same words whether nobody has it or only another company does.
  if (input.product_name !== undefined) {
    return { status: "not_found", message: "Your company has no product with that name. top_products lists product names." };
  }
  if (input.customer_email !== undefined) {
    const { rowCount } = await db.query("SELECT 1 FROM customers WHERE org_id = $1 AND lower(email) = lower($2)", [
      orgId,
      input.customer_email,
    ]);
    if (!rowCount) {
      return { status: "not_found", message: "Your company has no customer with that email. best_customers lists customer emails." };
    }
    return { status: "no_match", message: `This customer has no orders${period(input)}.` };
  }
  if (input.question === "inactive_customers") {
    return { status: "no_match", message: `Every customer has ordered on or after ${input.since}.` };
  }
  return { status: "no_match", message: `There are no sales${period(input)}. Your sales run from ${first} to ${last}.` };
}

/** The same answer as short text, for apps that show the model only the text part of a result. */
export function answerText({ message, rows }: Answer): string {
  const lines = rows.map((row) => `- ${Object.entries(row).map(([key, value]) => `${key}: ${value ?? "none"}`).join(", ")}`);
  return [message, ...lines].join("\n");
}
