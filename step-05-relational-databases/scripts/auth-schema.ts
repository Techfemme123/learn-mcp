// Used only by `npm run auth:generate`. Better Auth's CLI runs in Node and can't reach D1,
// so it reads the schema from an empty in-memory SQLite database (the same SQL dialect as D1)
// built with the Worker's exact plugin list, and writes the CREATE TABLE statements to a
// D1 migration file. Nothing here is deployed, and the secret is a placeholder.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth-config";

export const auth = createAuth({
  database: new DatabaseSync(":memory:"),
  baseURL: "http://localhost:5173",
  secret: "schema-generation-only-placeholder-not-a-secret",
});
