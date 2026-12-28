import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Client } from "pg";
import { readDatabaseUrl } from "../../scripts/neon.ts";
import { TEST_PREFIX } from "../test-prefix.ts";

// Each test run makes its own empty Postgres database on the step-05-test branch and deletes
// it afterwards. The rules here keep a test run away from the dev and deployed branches.

const DAY_MS = 24 * 60 * 60 * 1000;

/** The host without Neon's "-pooler", so a branch's pooled and direct hosts compare as equal. */
export function comparableHost(url: URL): string {
  return url.hostname.toLowerCase().replace("-pooler", "");
}

/**
 * The test branch's connection string, or an error that stops the run. It must be able to
 * compare the test host with both other branches: a missing file stops the run too.
 */
export function readTestBranch(dir = "."): URL {
  const test = readDatabaseUrl(join(dir, ".env.test"), "TEST_DATABASE_URL");
  for (const file of [".env.dev", ".env.step-05"]) {
    const other = readDatabaseUrl(join(dir, file), "MIGRATION_DATABASE_URL");
    if (comparableHost(test) === comparableHost(other)) {
      throw new Error(`.env.test points at the same Neon branch as ${file}. Use the step-05-test branch's connection string.`);
    }
  }
  if (test.hostname.includes("-pooler")) {
    throw new Error("TEST_DATABASE_URL in .env.test must be Neon's direct connection string, not the pooled one.");
  }
  return test;
}

/** A new name: the prefix, the time (so old leftovers can be found) and a random ending. */
export function newTestDatabaseName(now = Date.now()): string {
  return `${TEST_PREFIX}${now}_${randomBytes(4).toString("hex")}`;
}

/** The same server and login, but another database. */
export function withDatabase(url: URL, name: string): URL {
  const copy = new URL(url);
  copy.pathname = `/${name}`;
  return copy;
}

// A database name can't be a query parameter, so it is checked before it goes into the SQL.
function assertTestName(name: string): void {
  if (!name.startsWith(TEST_PREFIX) || !/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`Refused: only databases whose names start with ${TEST_PREFIX} are test databases.`);
  }
}

export async function createTestDatabase(admin: Client, name: string): Promise<void> {
  assertTestName(name);
  await admin.query(`CREATE DATABASE "${name}"`);
}

/** The only place that deletes a database. FORCE closes connections a test left open. */
export async function dropTestDatabase(admin: Pick<Client, "query">, name: string): Promise<void> {
  assertTestName(name);
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
}

/** Of these databases, the test ones a crashed run left behind more than a day ago. */
export function oldTestDatabases(names: string[], now = Date.now()): string[] {
  return names.filter((name) => {
    const madeAt = /^(\d+)_[0-9a-f]+$/.exec(name.startsWith(TEST_PREFIX) ? name.slice(TEST_PREFIX.length) : "")?.[1];
    return madeAt !== undefined && now - Number(madeAt) > DAY_MS;
  });
}

export async function dropOldTestDatabases(admin: Client): Promise<void> {
  const { rows } = await admin.query<{ datname: string }>("SELECT datname FROM pg_database");
  for (const name of oldTestDatabases(rows.map((row) => row.datname))) await dropTestDatabase(admin, name);
}
