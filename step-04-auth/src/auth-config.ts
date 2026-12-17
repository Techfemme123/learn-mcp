import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { adminAc, memberAc } from "better-auth/plugins/organization/access";
import { fetchClientMetadataResource } from "./cimd-fetch";

// This file has no Cloudflare imports, so Better Auth's CLI can load it in Node to
// generate the D1 schema (scripts/auth-schema.ts). The Worker's instance is in auth.ts.

/** Where the MCP endpoint lives. Tokens are issued for exactly this URL (their audience). */
export const MCP_PATH = "/mcp";
/** The access-token claim that carries the company (organization) chosen at sign-in. */
export const ORG_CLAIM = "org_id";
/** Standard scopes only: who the user is, plus a refresh token. Roles decide what they may do. */
export const SCOPES = ["openid", "profile", "email", "offline_access"];
/** The pages the Worker serves during sign-in (see pages.ts). */
export const PAGES = { signIn: "/sign-in", selectCompany: "/select-company", consent: "/consent" } as const;

/**
 * The URLs a token is checked against, built from the Worker's public origin:
 * the issuer (who signed it) and the resource (the audience it was issued for).
 * The /mcp guard in index.ts uses the same function, so the two can't drift apart.
 */
export function authUrls(baseURL: string) {
  const origin = new URL(baseURL).origin;
  return { origin, issuer: `${origin}/api/auth`, resource: `${origin}${MCP_PATH}` };
}

type Membership = { organizationId: string; role: string };

type AuthSettings = {
  /** A D1 binding in the Worker; an in-memory SQLite database when generating the schema. */
  database: BetterAuthOptions["database"];
  /** The Worker's public origin, such as https://learn-mcp-step-04.<you>.workers.dev */
  baseURL: string;
  /** BETTER_AUTH_SECRET: signs cookies and the OAuth flow's signed query. */
  secret: string;
};

export function createAuth({ database, baseURL, secret }: AuthSettings) {
  const { origin, resource } = authUrls(baseURL);

  // The companies a user belongs to, read from the organization plugin's member table.
  async function membershipsOf(userId: string): Promise<Membership[]> {
    const { adapter } = await auth.$context;
    return adapter.findMany<Membership>({ model: "member", where: [{ field: "userId", value: userId }] });
  }

  // The company this sign-in is for: the session's active company if the user still
  // belongs to it, otherwise their first company. Never anything the client sends.
  async function companyForSession(userId: string, activeOrganizationId: unknown): Promise<string | undefined> {
    const memberships = await membershipsOf(userId);
    const active = memberships.find((m) => m.organizationId === activeOrganizationId);
    return (active ?? memberships[0])?.organizationId;
  }

  const auth = betterAuth({
    appName: "Stockroom",
    // Better Auth's routes live under /api/auth, so the issuer is <origin>/api/auth.
    baseURL: origin,
    secret,
    database,

    // Choice 1: email and password, so sign-in works locally and in tests with no outside
    // accounts. There's no email sender yet, so addresses aren't verified (see NOTES.md).
    emailAndPassword: { enabled: true, minPasswordLength: 12 },

    // Count sign-in attempts in D1, not in a Worker's memory, which isn't shared between copies.
    rateLimit: { enabled: true, storage: "database" },
    // Behind Cloudflare the caller's IP is in cf-connecting-ip; without it every request
    // would share one rate-limit bucket.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

    databaseHooks: {
      user: {
        create: {
          // Every user belongs to a company: a first sign-up creates a personal one,
          // with the new user as its admin (creatorRole below).
          after: async (user): Promise<void> => {
            await auth.api.createOrganization({
              body: { name: `${user.name}'s company`, slug: `personal-${user.id}`.toLowerCase(), userId: user.id },
            });
          },
        },
      },
      session: {
        create: {
          // Choice 3: a new session starts in the user's first company, so a user with
          // one company never has to choose.
          before: async (session) => {
            const [first] = await membershipsOf(session.userId);
            return { data: { ...session, activeOrganizationId: first?.organizationId ?? null } };
          },
        },
      },
    },

    plugins: [
      // Signs access tokens as JWTs and publishes the public keys at /api/auth/jwks,
      // so the /mcp guard can check a token without a database lookup (choice 4).
      jwt(),

      // Companies (tenants), their members and roles. Choice 2: only admin and member;
      // whoever creates a company is its admin. "owner" is left out on purpose.
      // adminAc and memberAc are the plugin's built-in permission sets for those two roles.
      organization({
        roles: { admin: adminAc, member: memberAc },
        creatorRole: "admin",
        // Users can't create extra companies themselves: they get a personal one and join
        // others by invitation. The sign-up hook above calls createOrganization with no
        // session (a server "system" action), which Better Auth still allows.
        allowUserToCreateOrganization: false,
      }),

      // mcp() IS the OAuth authorization server (it wraps oauthProvider(), so don't add that too).
      // It also serves /.well-known/oauth-protected-resource[/mcp], which tells clients
      // where to sign in.
      mcp({
        // The protected resource. Every token's audience is this URL, and the guard on
        // /mcp refuses tokens issued for anything else.
        resource,
        loginPage: PAGES.signIn,
        consentPage: PAGES.consent,
        scopes: SCOPES,
        // Only sign-in on behalf of a person. The default also allows client_credentials,
        // which would let an app get a token with no user behind it.
        grantTypes: ["authorization_code", "refresh_token"],

        // Choice 5: Dynamic Client Registration stays on as the fallback the 2026-07-28 spec
        // still allows, for clients that don't send a Client ID Metadata Document. It has to be
        // unauthenticated, because an AI app registers before anyone has signed in.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,

        // Choice 3: the company goes into the token. A user in more than one company picks
        // one on the select-company page before consenting.
        postLogin: {
          page: PAGES.selectCompany,
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const memberships = await membershipsOf(user.id);
            if (memberships.length <= 1) return false;
            // Coming back from the picker is only a claim, so check the choice is a real membership.
            const chose = memberships.some((m) => m.organizationId === session.activeOrganizationId);
            return !(isContinuation && chose);
          },
          // Consent is stored per company, and this value comes back as referenceId below.
          consentReferenceId: async ({ user, session }) => {
            const orgId = await companyForSession(user.id, session.activeOrganizationId);
            if (!orgId) throw new Error("This user doesn't belong to any company");
            return orgId;
          },
        },
        customAccessTokenClaims: ({ user, referenceId }) => {
          if (!user) return {};
          // Throwing stops the token from being issued: a user's token must name a company.
          if (!referenceId) throw new Error("No company was chosen for this sign-in");
          return { [ORG_CLAIM]: referenceId };
        },
      }),

      // Client ID Metadata Documents: the 2026-07-28 spec's preferred way for an AI app to
      // say who it is. Its client_id is a URL to its own description, which we fetch.
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
