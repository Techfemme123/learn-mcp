import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { addMember, callAs, createUser, post, readRpc, tokenFor, type TestUser } from "./helpers";

// Per-user notes and the admin-only tool. Each user has their own token, exactly as two
// people connecting the server from their own Claude or ChatGPT would.

describe("notes are private to each user", () => {
  let alice: TestUser; // admin of her personal company
  let bob: TestUser; // another person in another company
  let aliceToken: string;
  let bobToken: string;
  let noteId: string;

  beforeAll(async () => {
    alice = await createUser("Alice");
    bob = await createUser("Bob");
    aliceToken = await tokenFor(alice);
    bobToken = await tokenFor(bob);
    const created = await callAs(aliceToken, "create_note", { title: "Alice's secret", body: "Only for Alice" });
    noteId = created.structuredContent.id;
  }, 30_000);

  it("stores the note under org:<orgId>:user:<userId>:note:<noteId>", async () => {
    const key = `org:${alice.orgId}:user:${alice.userId}:note:${noteId}`;
    expect(await env.NOTES.get(key)).not.toBeNull();
    // Nothing is left under step 3's shared key.
    expect(await env.NOTES.get(`note:${noteId}`)).toBeNull();
  });

  it("doesn't let another user read, list or delete it", async () => {
    const read = await callAs(bobToken, "get_note", { id: noteId });
    expect(read.isError).toBe(true);

    const listed = await callAs(bobToken, "list_notes", {});
    expect(listed.structuredContent.notes.map((n: { id: string }) => n.id)).not.toContain(noteId);

    expect((await callAs(bobToken, "delete_note", { id: noteId })).isError).toBe(true);
    // Alice's note is still there.
    expect((await callAs(aliceToken, "get_note", { id: noteId })).structuredContent.body).toBe("Only for Alice");
  });

  it("doesn't let another user read it as a note:// resource", async () => {
    const response = await post("resources/read", { uri: `note://${noteId}` }, bobToken);
    expect((await readRpc(response)).error).toBeDefined();

    const listed = (await readRpc(await post("resources/list", {}, bobToken))).result;
    expect(listed.resources.map((r: { uri: string }) => r.uri)).not.toContain(`note://${noteId}`);
  });

  it("keeps notes private between two people in the same company too", async () => {
    // Bob joins Alice's company and connects for it: same company, still not his note.
    await addMember(alice.orgId, bob.userId, "member");
    const bobInAlicesCompany = await tokenFor({ userId: bob.userId, orgId: alice.orgId });
    expect((await callAs(bobInAlicesCompany, "get_note", { id: noteId })).isError).toBe(true);
  });
});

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
