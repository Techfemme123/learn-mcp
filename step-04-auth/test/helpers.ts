import { env, exports } from "cloudflare:workers";
import { auth } from "../src/auth";
import { authUrls, ORG_CLAIM } from "../src/auth-config";

// Test helpers: real users in the test D1 database, and real access tokens signed with
// the Worker's own keys, shaped like the ones mcp() issues (issuer, audience, azp, scope,
// org_id). The OAuth sign-in screens themselves are tried by hand from Claude and ChatGPT.

export const urls = authUrls(env.BETTER_AUTH_URL);
const TEST_CLIENT = "https://client.example.test/oauth/client.json";

export type TestUser = { userId: string; orgId: string };

/** Signs up a new user, which also creates their personal company with them as admin. */
export async function createUser(name = "Test User"): Promise<TestUser> {
  const email = `${crypto.randomUUID()}@example.test`;
  const { user } = await auth.api.signUpEmail({ body: { name, email, password: "a-long-test-password-123" } });
  const member = await env.DB.prepare('SELECT "organizationId" FROM "member" WHERE "userId" = ?')
    .bind(user.id)
    .first<{ organizationId: string }>();
  if (!member) throw new Error("sign-up did not create a personal company");
  return { userId: user.id, orgId: member.organizationId };
}

/** An access token for /mcp. Pass overrides to break one claim at a time. */
export async function tokenFor(user: TestUser, overrides: Record<string, unknown> = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = {
    iss: urls.issuer,
    aud: urls.resource,
    sub: user.userId,
    azp: TEST_CLIENT,
    scope: "openid profile email offline_access",
    [ORG_CLAIM]: user.orgId,
    iat: now,
    exp: now + 600,
    ...overrides,
  };
  // A claim set to undefined is left out of the token altogether.
  for (const key of Object.keys(payload)) if (payload[key] === undefined) delete payload[key];
  const { token } = await auth.api.signJWT({ body: { payload } });
  return token;
}

export type RpcReply = { result?: any; error?: { code: number; message: string } };

/** POSTs one JSON-RPC request to /mcp with the given token (or none) and returns the raw response. */
export function post(method: string, params: Record<string, unknown>, token?: string): Promise<Response> {
  return exports.default.fetch("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

/** Reads a JSON-RPC reply that may come as plain JSON or as a short SSE stream. */
export async function readRpc(response: Response): Promise<RpcReply> {
  const text = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? (text.split("\n").find((line) => line.startsWith("data:") && line.length > 6) ?? "").slice(5)
    : text;
  return JSON.parse(json) as RpcReply;
}

/** Adds an existing user to a company with a role, as an accepted invitation would. */
export async function addMember(orgId: string, userId: string, role: "admin" | "member"): Promise<void> {
  await env.DB.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

export type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: any;
};

/** A tools/call made with the given token, returning just the tool's result. */
export async function callAs(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const response = await post("tools/call", { name, arguments: args }, token);
  if (response.status !== 200) throw new Error(`tools/call ${name} returned HTTP ${response.status}`);
  return (await readRpc(response)).result as ToolResult;
}
