import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: { id: string; title: string; body?: string; notes?: { id: string }[] };
};

type RpcReply = { result?: any; error?: { code: number; message: string } };

// Send one JSON-RPC request to the Worker's /mcp endpoint, as a client would.
async function rpc(method: string, params: Record<string, unknown>): Promise<RpcReply> {
  const response = await exports.default.fetch("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(response.status).toBe(200);

  // The server may answer as plain JSON or as a short SSE stream; accept both.
  const text = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? (text.split("\n").find((line) => line.startsWith("data:") && line.length > 6) ?? "").slice(5)
    : text;
  return JSON.parse(json) as RpcReply;
}

// A tools/call, returning just the tool's result.
async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return (await rpc("tools/call", { name, arguments: args })).result as ToolResult;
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

describe("notes as resources", () => {
  it("lists a new note as note://{id} and reads its text back", async () => {
    const created = await call("create_note", { title: "Karachi order", body: "Ship 20 boxes", tag: "client" });
    const id = created.structuredContent!.id;
    const uri = `note://${id}`;

    const templates = await rpc("resources/templates/list", {});
    expect(templates.result.resourceTemplates.map((t: { uriTemplate: string }) => t.uriTemplate)).toContain("note://{id}");

    const listed = await rpc("resources/list", {});
    const entry = listed.result.resources.find((r: { uri: string }) => r.uri === uri);
    expect(entry).toMatchObject({ name: "Karachi order", mimeType: "text/markdown" });

    const read = await rpc("resources/read", { uri });
    expect(read.result.contents[0].text).toContain("Ship 20 boxes");
    expect(read.result.contents[0].text).toContain("# Karachi order");

    // Once deleted, the note is gone from the list and reading it is a clear error.
    await call("delete_note", { id });
    const after = await rpc("resources/list", {});
    expect(after.result.resources.map((r: { uri: string }) => r.uri)).not.toContain(uri);
    const gone = await rpc("resources/read", { uri });
    expect(gone.error).toBeDefined();
  });

  it("returns an error, not a crash, for a URI that is not a note ID", async () => {
    const bad = await rpc("resources/read", { uri: "note://not-a-real-id" });
    expect(bad.error).toBeDefined();
  });
});

describe("summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const listed = await rpc("prompts/list", {});
    const prompt = listed.result.prompts.find((p: { name: string }) => p.name === "summarize_notes");
    expect(prompt).toBeDefined();
    expect(prompt.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);
  });

  it("builds a message that points the model at the notes tools", async () => {
    const all = await rpc("prompts/get", { name: "summarize_notes", arguments: {} });
    expect(all.result.messages[0].content.text).toContain("list_notes");
    expect(all.result.messages[0].content.text).toContain("all my notes");

    const client = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "client" } });
    expect(client.result.messages[0].content.text).toContain('tagged "client"');
  });

  it("refuses a tag that does not exist", async () => {
    const bad = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "shopping" } });
    expect(bad.error).toBeDefined();
  });
});

describe("list-changed notification", () => {
  it("accepts a subscriptions/listen stream for resource-list changes", async () => {
    // Open a subscriptions/listen stream, as a client would, asking for resource-list changes.
    const listen = await exports.default.fetch("http://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "subscriptions/listen",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "subscriptions/listen",
        params: {
          notifications: { resourcesListChanged: true },
          // subscriptions/listen exists only in the 2026-07-28 protocol, so it carries the new envelope.
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    expect(listen.status).toBe(200);
    expect(listen.headers.get("content-type")).toContain("text/event-stream");

    // The server's first message on the stream acknowledges the subscription.
    const reader = listen.body!.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes("acknowledged")) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += decoder.decode(value);
    }
    expect(seen).toContain("notifications/subscriptions/acknowledged");
    expect(seen).toContain("resourcesListChanged");
    await reader.cancel();

    // Note: we don't assert that create_note's notification arrives on this stream. A Worker
    // can't write to a stream owned by a different request, so in a stateless Worker the
    // notification is best-effort (see NOTES.md). Step 11's Durable Objects fix that.
  });
});
