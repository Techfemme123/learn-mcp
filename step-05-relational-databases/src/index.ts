import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { auth } from "./auth";
import { authUrls } from "./auth-config";
import { compareDesigns, compareInput, compareOutput, comparisonText } from "./compare-designs";
import { errorCode, withReadOnlyDb } from "./db";
import { renderPage } from "./pages";
import {
  answerQuestion,
  answerText,
  inputProblem,
  questionInput,
  questionList,
  questionOutput,
} from "./sales-questions";
import { readSalesSchema, salesSchemaOutput, salesSchemaText } from "./sales-schema";
import { forbidden, resolveTenant, ROLES, type Tenant } from "./tenant";

// One person in the caller's company, as list_company_members returns them.
const memberSchema = z.object({
  name: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
  joinedAt: z.coerce.string(),
});

function reply<T extends Record<string, unknown>>(text: string, structuredContent: T) {
  return { content: [{ type: "text" as const, text }], structuredContent };
}

function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

// Runs a sales tool, and turns any database failure into a safe message.
async function salesTool<T>(name: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    // A raw Postgres error can name the host or the user, so only its short code is logged.
    console.error(`${name} failed:`, errorCode(error));
    return toolError("The sales database can't answer right now. Try again in a moment.");
  }
}

// The caller worked out by the /mcp guard below, handed over in authInfo.extra.
function tenantOf(ctx: McpRequestContext): Tenant {
  const tenant = ctx.authInfo?.extra?.tenant as Tenant | undefined;
  // Every request reaches here through the guard, so this is a bug, not a user error.
  if (!tenant) throw new Error("createServer was called without a verified caller");
  return tenant;
}

// A new server for every request, built for one caller, so two users can never share data.
// Tool handlers read the caller from `tenant` (user ID, company and current role), never
// from their arguments.
function createServer(ctx: McpRequestContext) {
  const tenant = tenantOf(ctx);
  const server = new McpServer({ name: "learn-mcp-step-05", version: "0.1.0" });

  server.registerTool(
    "get_current_user",
    {
      title: "Get current user",
      description:
        "Show who is signed in to this connection: their user ID, the company they connected for and " +
        "their role in it (admin or member). Use when the user asks who they are signed in as, which " +
        "company they are working in, or whether they are an admin.",
      inputSchema: z.object({}),
      outputSchema: z.object({ userId: z.string(), orgId: z.string(), role: z.enum(ROLES) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const { userId, orgId, role } = tenant;
      return reply(`Signed in as user ${userId}, ${role} of company ${orgId}.`, { userId, orgId, role });
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company: name, email, role (admin or member) and when " +
        "they joined, one page at a time. Admins only: for anyone else it returns a forbidden error. " +
        "Use when an admin asks who is in their company or who the admins are.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(50).describe("Most members to return in this page"),
        offset: z.number().int().min(0).max(100_000).default(0).describe("How many members to skip (nextOffset from the previous page)"),
      }),
      outputSchema: z.object({ members: z.array(memberSchema), nextOffset: z.number().int().optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, offset }) => {
      // The role was read from D1 for this request, so a demoted admin is refused at once.
      if (tenant.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: "Forbidden (403): only a company admin can list its members. Your role is member; ask an admin.",
            },
          ],
        };
      }
      // Only the caller's own company, taken from the verified token. One extra row tells us
      // whether there is another page.
      const { results } = await env.DB.prepare(
        `SELECT u."name" AS name, u."email" AS email, m."role" AS role, m."createdAt" AS joinedAt
           FROM "member" m JOIN "user" u ON u."id" = m."userId"
          WHERE m."organizationId" = ?
          ORDER BY m."createdAt", m."id"
          LIMIT ? OFFSET ?`,
      )
        .bind(tenant.orgId, limit + 1, offset)
        .all<z.infer<typeof memberSchema>>();
      const members = results.slice(0, limit).map((m) => memberSchema.parse(m));
      const nextOffset = results.length > limit ? offset + limit : undefined;
      const lines = members.map((m) => `- ${m.name} <${m.email}> (${m.role})`);
      const more = nextOffset !== undefined ? `\nThere are more members: call again with offset ${nextOffset}.` : "";
      return reply(`${lines.join("\n") || "No members found."}${more}`, { members, nextOffset });
    },
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales tables",
      description:
        "Show how the sales database is designed: its five tables (customers, categories, products, orders, " +
        "order_items) with their columns, types, primary keys, foreign keys and rules. Use when the user asks " +
        "how the sales data is organized, how the tables are linked, or why the design looks this way. " +
        "It returns the design only, never any sales, customers or totals.",
      inputSchema: z.object({}),
      outputSchema: salesSchemaOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () =>
      salesTool("describe_schema", async () => {
        const schema = await withReadOnlyDb(readSalesSchema);
        if (!schema) return toolError("The sales tables aren't set up in this database yet. Its migrations need to run first.");
        return reply(salesSchemaText(schema), schema);
      }),
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten fixed questions about the signed-in user's own company's sales. Use when the user asks " +
        "about revenue, products, customers, orders or prices. Pick the closest question and give only the inputs " +
        "listed for it. Without dates it covers all sales. Amounts are in Pakistani rupees, at the price on the " +
        `day of the sale. If none of the ten fits, say so rather than guess.\n${questionList}`,
      inputSchema: questionInput,
      outputSchema: questionOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      const problem = inputProblem(input);
      if (problem) return toolError(problem);
      return salesTool("answer_business_question", async () => {
        // The company comes from the verified token, never from the input.
        const answer = await withReadOnlyDb((db) => answerQuestion(db, tenant.orgId, input));
        return reply(answerText(answer), answer);
      });
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the tables",
      description:
        "Answer one question twice, from the old flat sales spreadsheet and from the clean tables, and show where they " +
        "differ and what problems the spreadsheet causes. Use when the user asks why the data was moved out of a " +
        "spreadsheet, why the spreadsheet and the tables disagree, or why a customer had two different cities. The " +
        "spreadsheet is shared, made-up sample data, not the company's own. For ordinary sales questions use " +
        "answer_business_question instead.",
      inputSchema: compareInput,
      outputSchema: compareOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ question }) =>
      salesTool("compare_designs", async () => {
        // The company comes from the verified token, never from the input.
        const comparison = await withReadOnlyDb((db) => compareDesigns(db, tenant.orgId, question));
        return reply(comparisonText(comparison), comparison);
      }),
  );

  return server;
}

// The handler is created once. It calls createServer for each request and serves /mcp.
const handler = createMcpHandler(createServer);

const { issuer, resource } = authUrls(env.BETTER_AUTH_URL);

// The guard on /mcp. requireMcpAuth checks the bearer token's signature against our own
// signing keys (read in-process from D1, no HTTP call), its issuer, its audience (this
// /mcp URL, so a token issued for another server is refused) and its expiry. With no token,
// or a bad one, it answers 401 with a WWW-Authenticate header whose resource_metadata
// points at /.well-known/oauth-protected-resource/mcp, which is how Claude and ChatGPT
// discover where to sign in.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    // The token is genuine. Now: which company, and what role there today?
    const result = await resolveTenant(claims, env.DB);
    if (!result.ok) return forbidden(result.reason);

    const token = request.headers.get("authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "";
    const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
    return handler.fetch(request, {
      authInfo: { token, clientId: result.tenant.clientId, scopes, expiresAt: claims.exp, extra: { tenant: result.tenant } },
    });
  },
  { issuer, resource },
);

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // Better Auth: sign-in, the OAuth endpoints (authorize, token, register, consent),
    // the JWKS, and both discovery documents under /.well-known/. Its plugins answer
    // /.well-known/* before its own /api/auth routing, so one handler serves them all.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    // The sign-in, choose-company and consent pages.
    const page = request.method === "GET" ? renderPage(pathname) : null;
    if (page) return page;

    if (pathname === "/mcp") {
      // A CORS preflight carries no token and reads no data, so the MCP handler answers it.
      if (request.method === "OPTIONS") return handler(request, env, ctx);
      // Every real MCP request needs a valid token.
      return protectedMcp(request);
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
