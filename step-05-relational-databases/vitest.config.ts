import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { newTestDatabaseName, readTestBranch, withDatabase } from "./test/neon/test-database.ts";

export default defineConfig(async () => {
  // Stop here, before anything connects, if the test database isn't safely set up.
  const branch = readTestBranch();
  // This run's own database. test/neon/global-setup.ts creates it and deletes it.
  const name = (process.env.STEP_05_TEST_DATABASE ??= newTestDatabaseName());

  // Read the D1 migrations here, in Node, and hand them to the tests as a binding;
  // test/apply-migrations.ts applies them before any test runs.
  const migrations = await readD1Migrations("./migrations");
  const testBindings = { TEST_MIGRATIONS: migrations, DATABASE_URL: withDatabase(branch, name).href };

  return {
    // cloudflareTest looks up packages with these top-level settings, not its own project's.
    // Without "workerd" here, pg gets its empty stand-in for Node instead of its Workers socket.
    // This list replaces Vite's default one, so it keeps Vite's own "development|production".
    ssr: { resolve: { conditions: ["workerd", "worker", "module", "browser", "development|production"] } },
    test: {
      globalSetup: ["./test/neon/global-setup.ts"],
      projects: [
        {
          // The server's tests run inside the Workers runtime (workerd), using this step's
          // cloudflare.config.ts, so they exercise the same Worker cf dev and cf deploy run.
          plugins: [cloudflareTest({ config: true, miniflare: { bindings: testBindings } })],
          test: { name: "worker", include: ["test/*.test.ts"], setupFiles: ["./test/apply-migrations.ts"] },
        },
        {
          // The migration runner and the test-database rules are Node scripts, so test them in Node.
          test: { name: "node", include: ["test/neon/*.test.ts"], environment: "node", testTimeout: 60_000 },
        },
      ],
    },
  };
});
