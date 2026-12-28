import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { TEST_PREFIX } from "./test-prefix";

// Never run a test against the dev branch in .dev.vars: the Worker must have been given
// this run's own database.
if (!new URL(env.DATABASE_URL).pathname.startsWith(`/${TEST_PREFIX}`)) {
  throw new Error("The tests' Worker is not connected to a test database.");
}

// Each test run starts with an empty D1 database, so create Better Auth's tables first,
// from the same migration files cf d1 migrations apply uses. Already-applied ones are skipped.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
