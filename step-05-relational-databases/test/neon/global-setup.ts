import { migrate } from "../../scripts/migrate.ts";
import { connect } from "../../scripts/neon.ts";
import { createTestDatabase, dropOldTestDatabases, dropTestDatabase, readTestBranch, withDatabase } from "./test-database.ts";

// Runs once, in Node, around the whole test run: make this run's database, apply the real
// migrations to it, and delete it at the end, whether or not the tests passed.
export default async function setup() {
  const branch = readTestBranch();
  const name = process.env.STEP_05_TEST_DATABASE; // chosen in vitest.config.ts, which also gives it to the Worker
  if (!name) throw new Error("vitest.config.ts did not choose a test database name.");

  const teardown = async () => {
    const admin = await connect(branch);
    try {
      await dropTestDatabase(admin, name);
    } finally {
      await admin.end();
    }
  };

  const admin = await connect(branch);
  try {
    await dropOldTestDatabases(admin);
    await createTestDatabase(admin, name);
  } finally {
    await admin.end();
  }
  try {
    await migrate(withDatabase(branch, name));
  } catch (error) {
    await teardown(); // Vitest skips the teardown when setup itself fails
    throw error;
  }
  return teardown;
}
