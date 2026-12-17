// The extra binding vitest.config.ts gives the tests: the D1 migrations to apply.
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
