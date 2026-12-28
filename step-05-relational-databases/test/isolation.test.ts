import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { addMember, callAs, createUser, tokenFor, type TestUser } from "./helpers";

// The admin-only tool. Each user has their own token, exactly as two
// people connecting the server from their own Claude or ChatGPT would.

describe("list_company_members is for admins only", () => {
  let admin: TestUser;
  let member: TestUser;
  let adminToken: string;
  let memberToken: string;

  beforeAll(async () => {
    admin = await createUser("Admin Person");
    const other = await createUser("Member Person");
    await addMember(admin.orgId, other.userId, "member");
    member = { userId: other.userId, orgId: admin.orgId };
    adminToken = await tokenFor(admin);
    memberToken = await tokenFor(member);
  }, 30_000);

  it("refuses a member with a clear 403-style error", async () => {
    const result = await callAs(memberToken, "list_company_members");
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("Forbidden (403)");
    expect(result.structuredContent).toBeUndefined();
  });

  it("lists the company's members, with roles, for an admin", async () => {
    const result = await callAs(adminToken, "list_company_members");
    expect(result.isError).toBeFalsy();
    const people = result.structuredContent.members.map((m: { name: string; role: string }) => [m.name, m.role]);
    expect(people).toEqual([
      ["Admin Person", "admin"],
      ["Member Person", "member"],
    ]);
  });

  it("pages through members", async () => {
    const first = await callAs(adminToken, "list_company_members", { limit: 1 });
    expect(first.structuredContent.members).toHaveLength(1);
    expect(first.structuredContent.nextOffset).toBe(1);
    const second = await callAs(adminToken, "list_company_members", { limit: 1, offset: 1 });
    expect(second.structuredContent.members[0].name).toBe("Member Person");
    expect(second.structuredContent.nextOffset).toBeUndefined();
  });

  it("refuses an admin who has just been demoted, with the same token", async () => {
    await env.DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?')
      .bind("member", admin.userId, admin.orgId)
      .run();
    expect((await callAs(adminToken, "list_company_members")).isError).toBe(true);
  });
});
