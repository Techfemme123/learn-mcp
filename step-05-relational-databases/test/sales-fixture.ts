import { env } from "cloudflare:workers";
import { Client } from "pg";

// Writes a small set of sales for one company into this run's own test database.
// The server itself can only read, so the tests need a connection of their own.

export type Sales = {
  customers: { name: string; email: string; city: string }[];
  products: { name: string; category: string; price: number }[];
  /** items: [product name, price paid, quantity] */
  orders: { no: string; date: string; email: string; items: [string, number, number][] }[];
};

export async function runSql(statements: [sql: string, params: unknown[]][]): Promise<void> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  client.on("error", () => {}); // the Workers socket reports a normal close as an error
  await client.connect();
  try {
    for (const [sql, params] of statements) await client.query(sql, params);
  } finally {
    await client.end();
  }
}

export async function addSales(orgId: string, { customers, products, orders }: Sales): Promise<void> {
  const items = orders.flatMap((o) => o.items.map(([product, price, quantity]) => ({ no: o.no, product, price, quantity })));
  await runSql([
    [
      `INSERT INTO customers (org_id, name, email, city)
       SELECT $1, name, email, city FROM jsonb_to_recordset($2::jsonb) AS x(name text, email text, city text)`,
      [orgId, JSON.stringify(customers)],
    ],
    [
      `INSERT INTO categories (org_id, name)
       SELECT DISTINCT $1, category FROM jsonb_to_recordset($2::jsonb) AS x(category text)`,
      [orgId, JSON.stringify(products)],
    ],
    [
      `INSERT INTO products (org_id, category_id, name, price)
       SELECT g.org_id, g.category_id, x.name, x.price
       FROM jsonb_to_recordset($2::jsonb) AS x(name text, category text, price numeric)
       JOIN categories AS g ON g.org_id = $1 AND g.name = x.category`,
      [orgId, JSON.stringify(products)],
    ],
    [
      `INSERT INTO orders (org_id, order_no, customer_id, order_date)
       SELECT c.org_id, x.no, c.customer_id, x.date
       FROM jsonb_to_recordset($2::jsonb) AS x(no text, date date, email text)
       JOIN customers AS c ON c.org_id = $1 AND c.email = x.email`,
      [orgId, JSON.stringify(orders)],
    ],
    [
      `INSERT INTO order_items (org_id, order_id, product_id, unit_price, quantity)
       SELECT o.org_id, o.order_id, p.product_id, x.price, x.quantity
       FROM jsonb_to_recordset($2::jsonb) AS x(no text, product text, price numeric, quantity integer)
       JOIN orders AS o ON o.org_id = $1 AND o.order_no = x.no
       JOIN products AS p ON p.org_id = $1 AND p.name = x.product`,
      [orgId, JSON.stringify(items)],
    ],
  ]);
}
