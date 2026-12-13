import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: { id: string; title: string; body?: string; notes?: { id: string }[] };
};

// Send one JSON-RPC tools/call to the Worker's /mcp endpoint, as a client would.
async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const response = await exports.default.fetch("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  expect(response.status).toBe(200);

  // The server may answer as plain JSON or as a short SSE stream; accept both.
  const text = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? (text.split("\n").find((line) => line.startsWith("data:") && line.length > 6) ?? "").slice(5)
    : text;
  return (JSON.parse(json) as { result: ToolResult }).result;
}

describe("notes tools", () => {
  // The first request loads the Worker's modules cold, so warm up once.
  beforeAll(async () => {
    await call("list_notes", {});
  }, 30_000);

  it("creates, reads, lists and deletes a note", async () => {
    const created = await call("create_note", { title: "Call Ali", body: "About the order", tag: "client" });
    const id = created.structuredContent!.id;

    const read = await call("get_note", { id });
    expect(read.structuredContent).toMatchObject({ title: "Call Ali", body: "About the order" });

    const listed = await call("list_notes", { tag: "client" });
    expect(listed.structuredContent!.notes!.map((n) => n.id)).toContain(id);

    expect((await call("delete_note", { id })).isError).toBeFalsy();

    const gone = await call("get_note", { id });
    expect(gone.isError).toBe(true);
    expect(gone.content[0]?.text).toContain("list_notes");
  });

  it("refuses input that breaks the schema", async () => {
    expect((await call("create_note", { title: "", body: "x" })).isError).toBe(true);
    expect((await call("create_note", { title: "x", body: "x", tag: "other" })).isError).toBe(true);
  });

  it("keeps 20 concurrent callers' notes separate", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `User ${i + 1}`);
    const replies = await Promise.all(titles.map((title) => call("create_note", { title, body: title })));
    replies.forEach((reply, i) => expect(reply.structuredContent!.title).toBe(titles[i]));
    expect(new Set(replies.map((r) => r.structuredContent!.id)).size).toBe(20);
  });
});
