import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Each test run starts with an empty D1 database, so create Better Auth's tables first,
// from the same migration files cf d1 migrations apply uses. Already-applied ones are skipped.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
