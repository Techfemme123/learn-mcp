import { env } from "cloudflare:workers";
import { createAuth } from "./auth-config";

// The Worker's Better Auth instance. All the options live in auth-config.ts, which has no
// Cloudflare imports so the schema script (scripts/auth-schema.ts) can load the same setup
// in Node. This file only plugs in the Worker's own bindings: the D1 database (auth data
// only), the public URL and the secret. It is created once per Worker, not per request,
// and keeps no user data in memory: everything it stores goes to D1.
export const auth = createAuth({
  database: env.DB,
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
});

export type { Auth } from "./auth-config";
