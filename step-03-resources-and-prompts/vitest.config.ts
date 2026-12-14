import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Run the tests inside the Workers runtime (workerd), using this step's cloudflare.config.ts,
// so they exercise the same Worker that `cf dev` and `cf deploy` run.
export default defineConfig({
  plugins: [cloudflareTest({ config: true })],
});
