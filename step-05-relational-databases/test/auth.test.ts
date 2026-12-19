import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createUser, post, readRpc, tokenFor, urls, type TestUser } from "./helpers";

// The /mcp guard: who gets in, who is refused, and what tool handlers see.

const whoAmI = (token?: string) => post("tools/call", { name: "get_current_user", arguments: {} }, token);

describe("/mcp requires a valid token", () => {
  let user: TestUser;
  beforeAll(async () => {
    user = await createUser("Guard Test");
  }, 30_000);

  it("answers a request with no token with 401 and points to the discovery document", async () => {
    const response = await whoAmI();
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    // This is how Claude and ChatGPT find out where to sign in.
    expect(challenge).toContain(`resource_metadata="${new URL(urls.resource).origin}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("refuses a token that isn't a JWT at all", async () => {
    expect((await whoAmI("not-a-real-token")).status).toBe(401);
  });

  it("refuses a token whose signature has been tampered with", async () => {
    const token = await tokenFor(user);
    const [header, payload] = token.split(".");
    expect((await whoAmI(`${header}.${payload}.AAAA`)).status).toBe(401);
  });

  it("refuses a token issued for another server (wrong audience)", async () => {
    const token = await tokenFor(user, { aud: "https://some-other-server.example/mcp" });
    expect((await whoAmI(token)).status).toBe(401);
  });

  it("refuses an expired token", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const token = await tokenFor(user, { iat: past - 600, exp: past });
    expect((await whoAmI(token)).status).toBe(401);
  });

  it("refuses with 403 a valid token that names no company", async () => {
    // A user who signed up but has no active company yet must not get a company-less
    // connection: sign-in falls back to their first company, and the guard is the backstop.
    const response = await whoAmI(await tokenFor(user, { org_id: undefined }));
    expect(response.status).toBe(403);
    expect((await readRpc(response)).error?.message).toContain("connect the server again");
  });

  it("refuses with 403 a token for a company the user doesn't belong to", async () => {
    const stranger = await createUser("Stranger");
    const response = await whoAmI(await tokenFor(user, { org_id: stranger.orgId }));
    expect(response.status).toBe(403);
  });
});

describe("tool handlers see the caller from the token", () => {
  it("gives the user ID, company and role, with the role read from D1 on every request", async () => {
    const user = await createUser("Role Test");
    const token = await tokenFor(user);

    const first = (await readRpc(await whoAmI(token))).result;
    // The creator of a personal company is its admin (step 4 choice 2).
    expect(first.structuredContent).toEqual({ userId: user.userId, orgId: user.orgId, role: "admin" });

    // Demote them in the database. The same, still-valid token now shows "member".
    await env.DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?')
      .bind("member", user.userId, user.orgId)
      .run();
    const second = (await readRpc(await whoAmI(token))).result;
    expect(second.structuredContent.role).toBe("member");

    // Remove them from the company: the next request is refused.
    await env.DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?')
      .bind(user.userId, user.orgId)
      .run();
    expect((await whoAmI(token)).status).toBe(403);
  });
});
