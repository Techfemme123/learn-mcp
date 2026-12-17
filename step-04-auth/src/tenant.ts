import { z } from "zod";
import { ORG_CLAIM } from "./auth-config";

// Who is calling, worked out once per request from a token that has already been verified
// (signature, issuer, audience and expiry) by requireMcpAuth in index.ts.

/** The roles a company member can have (step 4 choice 2). */
export const ROLES = ["admin", "member"] as const;
export type Role = (typeof ROLES)[number];

/** The caller, as tool handlers see it. Nothing here ever comes from a tool argument. */
export type Tenant = {
  /** The signed-in user (the token's `sub`). */
  userId: string;
  /** The company chosen when the user connected (the token's `org_id`). */
  orgId: string;
  /** The user's role in that company, read from the member table on this request. */
  role: Role;
  /** The AI app the user connected (the token's `azp`), for logs. */
  clientId: string;
};

export type TenantResult = { ok: true; tenant: Tenant } | { ok: false; reason: string };

// The claims we rely on. requireMcpAuth has checked the signature, so these are the
// auth server's own words; parsing them still guards against a token without a company.
const claimsSchema = z.object({
  sub: z.string().min(1),
  azp: z.string().min(1),
  [ORG_CLAIM]: z.string().min(1).optional(),
});

/**
 * Turns verified token claims into a Tenant. The company comes only from the token; the
 * role is looked up in D1 every time, so removing or demoting someone takes effect on
 * their next request, even though their token is still valid.
 */
export async function resolveTenant(claims: Record<string, unknown>, db: D1Database): Promise<TenantResult> {
  const parsed = claimsSchema.safeParse(claims);
  if (!parsed.success) return { ok: false, reason: "The access token is missing the user or client." };

  const { sub: userId, azp: clientId } = parsed.data;
  const orgId = parsed.data[ORG_CLAIM];
  if (!orgId) {
    return { ok: false, reason: "This connection has no company. Disconnect and connect the server again to choose one." };
  }

  // One small indexed lookup per request: is this user (still) in this company, and as what?
  const row = await db
    .prepare('SELECT role FROM "member" WHERE "userId" = ? AND "organizationId" = ? LIMIT 1')
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) {
    return { ok: false, reason: "You are no longer a member of the company this connection was made for." };
  }

  const role = z.enum(ROLES).safeParse(row.role);
  if (!role.success) return { ok: false, reason: `Your role "${row.role}" is not one this server knows.` };

  return { ok: true, tenant: { userId, orgId, role: role.data, clientId } };
}

/**
 * A 403 for a valid token that may not use the server. It isn't a 401: signing in again
 * as the same user wouldn't help unless they choose another company, which the message says.
 */
export function forbidden(reason: string): Response {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32003, message: `Forbidden: ${reason}` } },
    { status: 403 },
  );
}

/**
 * The start of every storage key that belongs to one user in one company:
 * org:<orgId>:user:<userId>:. Built only from the verified Tenant, never from tool input,
 * so a caller can't name a key outside their own space. Listing by this prefix returns
 * only their keys.
 */
export function userKeyPrefix(tenant: Tenant): string {
  return `org:${tenant.orgId}:user:${tenant.userId}:`;
}
