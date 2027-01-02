import type { Client } from "pg";
import { connect, readDatabaseUrl } from "./neon.ts";

// Copies the demo company's sales into another company, so a signed-in user has data to ask about.
//
//   npm run neon:seed:dev -- <org_id>        uses .env.dev      (branch step-05-dev)
//   npm run neon:seed:step-05 -- <org_id>    uses .env.step-05  (branch step-05, the deployed one)
//
// The companies are in D1, not here, so this script can't check that the org_id exists.

const DEMO_ORG = "org_demo";
const LOCK_ID = 505_006; // any fixed number that differs from the migration runner's

// Parents first, because a row can only point at rows that already exist.
const TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;
type Table = (typeof TABLES)[number];
export type RowCounts = Record<Table, number>;

// $1 is the target company and $2 is the demo company. The database gives every copy a new ID,
// so each join finds the new parent by a value that is unique in a company: email, name or order_no.
const COPY: Record<Table, string> = {
  customers: `
    INSERT INTO customers (org_id, name, email, city)
    SELECT $1::text, name, email, city
    FROM customers
    WHERE org_id = $2`,

  categories: `
    INSERT INTO categories (org_id, name)
    SELECT $1::text, name
    FROM categories
    WHERE org_id = $2`,

  products: `
    INSERT INTO products (org_id, category_id, name, price)
    SELECT new_category.org_id, new_category.category_id, old.name, old.price
    FROM products AS old
    JOIN categories AS old_category ON old_category.org_id = old.org_id AND old_category.category_id = old.category_id
    JOIN categories AS new_category ON new_category.org_id = $1 AND new_category.name = old_category.name
    WHERE old.org_id = $2`,

  orders: `
    INSERT INTO orders (org_id, order_no, customer_id, order_date)
    SELECT new_customer.org_id, old.order_no, new_customer.customer_id, old.order_date
    FROM orders AS old
    JOIN customers AS old_customer ON old_customer.org_id = old.org_id AND old_customer.customer_id = old.customer_id
    JOIN customers AS new_customer ON new_customer.org_id = $1 AND new_customer.email = old_customer.email
    WHERE old.org_id = $2`,

  order_items: `
    INSERT INTO order_items (org_id, order_id, product_id, unit_price, quantity)
    SELECT new_order.org_id, new_order.order_id, new_product.product_id, old.unit_price, old.quantity
    FROM order_items AS old
    JOIN orders AS old_order ON old_order.org_id = old.org_id AND old_order.order_id = old.order_id
    JOIN orders AS new_order ON new_order.org_id = $1 AND new_order.order_no = old_order.order_no
    JOIN products AS old_product ON old_product.org_id = old.org_id AND old_product.product_id = old.product_id
    JOIN products AS new_product ON new_product.org_id = $1 AND new_product.name = old_product.name
    WHERE old.org_id = $2`,
};

async function countRows(db: Client, orgId: string): Promise<RowCounts> {
  const counts = {} as RowCounts;
  for (const table of TABLES) {
    // The table name comes from the fixed list above. The company is always a parameter.
    const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [orgId]);
    counts[table] = rows[0].n;
  }
  return counts;
}

/** Copies all of org_demo's sales into an empty company, or changes nothing. Returns the rows added. */
export async function seedCompany(url: URL, orgId: string): Promise<RowCounts> {
  // A space is always a mistake here: company IDs have none, and " org_demo" must not slip through.
  if (!orgId || /\s/.test(orgId)) throw new Error("Give the target company's org_id. It can't be empty or contain spaces.");
  if (orgId === DEMO_ORG) throw new Error(`${DEMO_ORG} is the company being copied. Choose another one.`);

  const db = await connect(url);
  try {
    await db.query("BEGIN");
    try {
      // Two runs at once would both see an empty company, so the second waits here for the first.
      await db.query("SELECT pg_advisory_xact_lock($1)", [LOCK_ID]);

      const existing = await countRows(db, orgId);
      const used = TABLES.filter((table) => existing[table] > 0);
      if (used.length) throw new Error(`${orgId} already has data in ${used.join(", ")}. Nothing was copied.`);

      const demo = await countRows(db, DEMO_ORG);
      if (demo.order_items === 0) throw new Error(`${DEMO_ORG} has no sales to copy. Run the migrations first.`);

      const copied = {} as RowCounts;
      for (const table of TABLES) {
        copied[table] = (await db.query(COPY[table], [orgId, DEMO_ORG])).rowCount ?? 0;
        // A join that finds no match drops the row without an error, so count before saving.
        if (copied[table] !== demo[table]) {
          throw new Error(`${table}: copied ${copied[table]} of ${demo[table]} rows. Nothing was kept.`);
        }
      }
      await db.query("COMMIT");
      return copied;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
  } finally {
    await db.end();
  }
}

// Run only when started from the command line, not when the tests import seedCompany().
if (import.meta.main) {
  const [file, orgId, ...extra] = process.argv.slice(2);
  try {
    if (!file) throw new Error("Say which env file to use, such as .env.dev.");
    if (extra.length) throw new Error("Give one org_id only.");
    const copied = await seedCompany(readDatabaseUrl(file, "MIGRATION_DATABASE_URL"), orgId ?? "");
    console.log(`Copied ${DEMO_ORG} into ${orgId}, using ${file}:`);
    for (const table of TABLES) console.log(`  ${table}: ${copied[table]} rows`);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
