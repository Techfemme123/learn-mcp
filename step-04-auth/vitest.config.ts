import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Run the tests inside the Workers runtime (workerd), using this step's cloudflare.config.ts,
// so they exercise the same Worker that `cf dev` and `cf deploy` run.
export default defineConfig(async () => {
  // Read the D1 migrations here, in Node, and hand them to the tests as a binding;
  // test/apply-migrations.ts applies them before any test runs.
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [cloudflareTest({ config: true, miniflare: { bindings: { TEST_MIGRATIONS: migrations } } })],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});
