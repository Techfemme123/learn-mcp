import { env, waitUntil } from "cloudflare:workers";
import { Client } from "pg";

// The business database: Neon Postgres. Sign-in data stays in D1 (env.DB).

const CONNECT_TIMEOUT_MS = 10_000; // Neon may need a moment to wake a sleeping branch
const STATEMENT_TIMEOUT = "5s"; // a query slower than this is a bug, not something to wait for

// Postgres errors can name the host or the user, so logs only ever get the short code.
export function errorCode(error: unknown): string {
  return (error as { code?: string } | null)?.code ?? "unknown";
}

/**
 * Runs `fn` with a database connection of its own, inside a read-only transaction.
 *
 * - One connection per call: a Worker can't share an open connection between requests.
 * - READ ONLY: Postgres itself refuses a write, even if a query is wrong.
 * - The caller must still filter every query by the company (org_id) from the verified token.
 */
export async function withReadOnlyDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const client = new Client({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  // Without a listener, a dropped connection is an unhandled error that crashes the request.
  // The Workers socket also reports our own normal close as an error, so ignore those.
  let closing = false;
  let reported = false;
  const reportLost = (error: unknown) => {
    if (!reported) console.error("Postgres connection lost:", errorCode(error));
    reported = true;
  };
  client.on("error", (error) => {
    if (!closing) reportLost(error);
  });

  try {
    try {
      await client.connect();
    } catch (error) {
      console.error("Postgres connection failed:", errorCode(error));
      // A new error, because the original can contain the host name.
      throw new Error("The sales database can't be reached right now. Try again in a moment.");
    }
    await client.query("BEGIN READ ONLY");
    // SET LOCAL lasts only for this transaction, so it is safe on Neon's pooled connections.
    await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    // When the server ends the connection, the query fails first, before the event above.
    if (errorCode(error).startsWith("57P")) reportLost(error);
    throw error;
  } finally {
    closing = true;
    // Close after the response is sent. If fn failed, closing also rolls the transaction back.
    waitUntil(client.end().catch((error) => console.error("Postgres close failed:", errorCode(error))));
  }
}
