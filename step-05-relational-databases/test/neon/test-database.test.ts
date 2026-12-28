import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_PREFIX } from "../test-prefix.ts";
import { comparableHost, dropTestDatabase, newTestDatabaseName, oldTestDatabases, readTestBranch } from "./test-database.ts";

// The rules that keep tests away from real data. The addresses are made up; nothing connects.

const address = (host: string) => `postgresql://user:made-up-password@${host}/neondb?sslmode=require`;

describe("readTestBranch", () => {
  let dir: string;
  const write = (file: string, text: string) => writeFileSync(join(dir, file), text);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "step-05-env-"));
    write(".env.test", `TEST_DATABASE_URL=${address("ep-test.example.test")}`);
    write(".env.dev", `MIGRATION_DATABASE_URL=${address("ep-dev.example.test")}`);
    write(".env.step-05", `MIGRATION_DATABASE_URL=${address("ep-live.example.test")}`);
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  it("accepts three different branches", () => {
    expect(readTestBranch(dir).hostname).toBe("ep-test.example.test");
  });

  it.each([".env.test", ".env.dev", ".env.step-05"])("stops when %s is missing", (file) => {
    rmSync(join(dir, file));
    expect(() => readTestBranch(dir)).toThrow(/is missing/);
  });

  it.each([".env.test", ".env.dev", ".env.step-05"])("stops when the variable in %s is empty", (file) => {
    write(file, "TEST_DATABASE_URL=\nMIGRATION_DATABASE_URL=\n");
    expect(() => readTestBranch(dir)).toThrow(/is not set in/);
  });

  it("stops on an invalid address without repeating it", () => {
    write(".env.test", "TEST_DATABASE_URL=made-up-password");
    expect(() => readTestBranch(dir)).toThrow(/not a valid Postgres connection string/);
    expect(() => readTestBranch(dir)).not.toThrow(/made-up-password/);
  });

  it.each([".env.dev", ".env.step-05"])("stops when the test branch is the one in %s, pooled or not", (file) => {
    write(file, `MIGRATION_DATABASE_URL=${address("EP-TEST-pooler.example.test")}`);
    expect(() => readTestBranch(dir)).toThrow(/same Neon branch/);
  });
});

it("treats a branch's pooled and direct hosts as the same", () => {
  const direct = new URL(address("ep-a-1.region.example.test"));
  const pooled = new URL(address("ep-a-1-pooler.region.example.test"));
  expect(comparableHost(pooled)).toBe(comparableHost(direct));
});

describe("deleting databases", () => {
  it.each(["neondb", "postgres", "my_learn_mcp_step05_test_1", "learn_mcp_step05", `${TEST_PREFIX}1"; DROP TABLE x; --`])(
    "refuses to delete %s",
    async (name) => {
      const query = vi.fn();
      await expect(dropTestDatabase({ query } as never, name)).rejects.toThrow(/Refused/);
      expect(query).not.toHaveBeenCalled();
    },
  );

  it("cleans up only test databases more than a day old", () => {
    const now = Date.now();
    const old = newTestDatabaseName(now - 25 * 60 * 60 * 1000);
    const recent = newTestDatabaseName(now - 60 * 1000);
    expect(oldTestDatabases([old, recent, "neondb", `${TEST_PREFIX}notes`], now)).toEqual([old]);
  });
});
