import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

// Send one JSON-RPC tools/call to the Worker's /mcp endpoint, as a client would.
async function callGreet(id: number, name: string): Promise<unknown> {
  const response = await exports.default.fetch("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name } },
    }),
  });
  expect(response.status).toBe(200);
  return readJsonRpc(response);
}

// The server may answer as plain JSON or as a short SSE stream; accept both.
async function readJsonRpc(response: Response): Promise<unknown> {
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const data = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trim())
      .find((line) => line.length > 0);
    if (data === undefined) throw new Error(`No data in SSE response: ${text}`);
    return JSON.parse(data);
  }
  return JSON.parse(text);
}

describe("greet under concurrency", () => {
  // The first request loads the Worker's modules cold (about 2.5 s locally), so warm up once
  // here: the test below then times the concurrent calls, not the cold start.
  beforeAll(async () => {
    await callGreet(0, "WarmUp");
  }, 30_000);

  it("keeps 20 concurrent callers' names separate", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User${i + 1}`);

    // Fire all 20 at once, so any state shared between requests would show up here.
    const replies = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

    replies.forEach((reply, i) => {
      // Each reply must carry its own request id and its own name, and no one else's.
      expect(reply).toMatchObject({
        jsonrpc: "2.0",
        id: i + 1,
        result: { structuredContent: { greeting: `Hello, ${names[i]}! Welcome to Stockroom.` } },
      });
      const text = JSON.stringify(reply);
      for (const other of names) {
        if (other !== names[i]) expect(text).not.toContain(`${other}!`);
      }
    });
  });
});
