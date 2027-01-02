import type { Client } from "pg";
import { z } from "zod";

// What describe_schema returns: the design of the sales tables, read from Postgres's own
// catalog, so it can't drift from the migrations. It reads no company's rows.

// Only these tables are ever described. Internal tables (schema_migrations, staging) are not listed.
const SALES_TABLES = {
  customers: "Who buys from the company, one row per customer.",
  categories: "The groups that products belong to, one row per category.",
  products: "What the company sells, one row per product, with today's catalog price.",
  orders: "One row per order: who ordered, and when.",
  order_items: "One row per product in an order, with the quantity and the price on the day of the sale.",
} as const;
type SalesTable = keyof typeof SALES_TABLES;
const TABLE_NAMES = Object.keys(SALES_TABLES) as SalesTable[];

const tableSchema = z.object({
  name: z.string(),
  description: z.string(),
  columns: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      required: z.boolean().describe("True when the column can't be empty (NOT NULL)"),
      generated: z.boolean().describe("True when the database gives the value itself"),
      note: z.string().optional(),
    }),
  ),
  primaryKey: z.array(z.string()),
  foreignKeys: z.array(
    z.object({ columns: z.array(z.string()), referencesTable: z.string(), referencesColumns: z.array(z.string()) }),
  ),
  unique: z.array(z.array(z.string())).describe("Each list of columns must be unique together"),
  checks: z.array(z.string()),
});
export const salesSchemaOutput = z.object({ tables: z.array(tableSchema) });
export type SalesSchema = z.infer<typeof salesSchemaOutput>;

type ColumnRow = {
  table_name: string;
  name: string;
  type: string;
  required: boolean;
  generated: boolean;
  note: string | null;
};
type ConstraintRow = {
  table_name: string;
  kind: "p" | "f" | "u" | "c"; // primary key, foreign key, unique, check
  columns: string[];
  references_table: string | null;
  references_columns: string[];
  definition: string;
};

// attnum > 0 skips Postgres's hidden system columns.
const COLUMNS_SQL = `
  SELECT t.relname::text AS table_name, a.attname::text AS name,
         format_type(a.atttypid, a.atttypmod) AS type,
         a.attnotnull AS required, a.attidentity <> '' AS generated,
         col_description(t.oid, a.attnum) AS note
  FROM pg_class AS t
  JOIN pg_namespace AS n ON n.oid = t.relnamespace
  JOIN pg_attribute AS a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE n.nspname = 'public' AND t.relkind = 'r' AND t.relname = ANY($1::text[])
  ORDER BY t.relname, a.attnum`;

// A key stores column numbers in order, so WITH ORDINALITY keeps that order in the names.
const columnNames = (table: string, numbers: string) => `
  ARRAY(SELECT a.attname::text
        FROM unnest(${numbers}) WITH ORDINALITY AS k(attnum, position)
        JOIN pg_attribute AS a ON a.attrelid = ${table} AND a.attnum = k.attnum
        ORDER BY k.position)`;

const CONSTRAINTS_SQL = `
  SELECT t.relname::text AS table_name, c.contype::text AS kind,
         ${columnNames("c.conrelid", "c.conkey")} AS columns,
         r.relname::text AS references_table,
         ${columnNames("c.confrelid", "c.confkey")} AS references_columns,
         pg_get_constraintdef(c.oid) AS definition
  FROM pg_constraint AS c
  JOIN pg_class AS t ON t.oid = c.conrelid
  JOIN pg_namespace AS n ON n.oid = t.relnamespace
  LEFT JOIN pg_class AS r ON r.oid = c.confrelid
  WHERE n.nspname = 'public' AND t.relname = ANY($1::text[]) AND c.contype IN ('p', 'f', 'u', 'c')
  ORDER BY t.relname, c.conname`;

/** The design of the five sales tables, or null if any is missing (the migrations haven't run). */
export async function readSalesSchema(db: Pick<Client, "query">): Promise<SalesSchema | null> {
  const columns = (await db.query<ColumnRow>(COLUMNS_SQL, [TABLE_NAMES])).rows;
  const constraints = (await db.query<ConstraintRow>(CONSTRAINTS_SQL, [TABLE_NAMES])).rows;

  const tables = TABLE_NAMES.map((name) => {
    const rules = constraints.filter((c) => c.table_name === name);
    return {
      name,
      description: SALES_TABLES[name],
      columns: columns
        .filter((c) => c.table_name === name)
        .map(({ name, type, required, generated, note }) => ({ name, type, required, generated, ...(note ? { note } : {}) })),
      primaryKey: rules.find((c) => c.kind === "p")?.columns ?? [],
      foreignKeys: rules
        .filter((c) => c.kind === "f")
        .map((c) => ({
          columns: c.columns,
          referencesTable: c.references_table ?? "",
          referencesColumns: c.references_columns,
        })),
      unique: rules.filter((c) => c.kind === "u").map((c) => c.columns),
      checks: rules.filter((c) => c.kind === "c").map((c) => c.definition),
    };
  });
  return tables.every((table) => table.columns.length > 0) ? { tables } : null;
}

/** The same design as short text, for apps that show the model only the text part of a result. */
export function salesSchemaText({ tables }: SalesSchema): string {
  const list = (names: string[]) => `(${names.join(", ")})`;
  return tables
    .map((t) =>
      [
        `${t.name}: ${t.description}`,
        ...t.columns.map(
          (c) =>
            `  - ${c.name} ${c.type}${c.required ? ", required" : ""}${c.generated ? ", generated" : ""}${c.note ? `. ${c.note}` : ""}`,
        ),
        `  Primary key: ${list(t.primaryKey)}`,
        ...t.foreignKeys.map((f) => `  Foreign key: ${list(f.columns)} points to ${f.referencesTable} ${list(f.referencesColumns)}`),
        ...t.unique.map((u) => `  Unique together: ${list(u)}`),
        ...t.checks.map((c) => `  Rule: ${c}`),
      ].join("\n"),
    )
    .join("\n\n");
}
