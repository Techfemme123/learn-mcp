import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { Client } from "pg";

// Shared by the migration runner and the test setup. Both run in Node, not in the Worker.
// Nothing here prints a connection string, host, user or password: errors name the file
// and the variable to fix, never the value.

/** Reads one Postgres connection string from a git-ignored env file, or stops with a clear error. */
export function readDatabaseUrl(file: string, name: string): URL {
  if (!existsSync(file)) {
    throw new Error(`${file} is missing. Create it with a line that starts ${name}= followed by the Neon connection string.`);
  }
  // Read from the file itself, not process.env, so a leftover shell variable can't point us elsewhere.
  const value = parseEnv(readFileSync(file, "utf8"))[name];
  if (!value) throw new Error(`${name} is not set in ${file}.`);

  const url = URL.canParse(value) ? new URL(value) : null;
  const isPostgres = url?.protocol === "postgresql:" || url?.protocol === "postgres:";
  if (!url || !isPostgres || !url.hostname || url.pathname.length < 2) {
    throw new Error(`${name} in ${file} is not a valid Postgres connection string.`);
  }
  return url;
}

/** Opens a connection. A failure is reported by its code only, because the full error can name the host. */
export async function connect(url: URL): Promise<Client> {
  const client = new Client({ connectionString: url.href, connectionTimeoutMillis: 15_000 });
  client.on("error", (error) => console.error("Postgres connection lost:", (error as { code?: string }).code ?? "unknown"));
  try {
    await client.connect();
    return client;
  } catch (error) {
    throw new Error(`Could not connect to Postgres (${(error as { code?: string }).code ?? "unknown error"}).`);
  }
}
