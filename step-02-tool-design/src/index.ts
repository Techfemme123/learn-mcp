import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// A new server for every request, so two users can never share data.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0" });

  server.registerTool(
    "greet",
    {
      description: "Greet a person by name. Use when the user asks to greet or say hello to someone.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe("The name of the person to greet"),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      description: "Get the current date and time, optionally in a given timezone. Use when the user asks what time it is.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe("IANA timezone name, for example Asia/Karachi. Defaults to UTC."),
      }),
      outputSchema: z.object({ time: z.string(), timezone: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async ({ timezone = "UTC" }) => {
      let time: string;
      try {
        time = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: timezone,
        }).format(new Date());
      } catch {
        // Tell the model how to fix the call instead of failing without a reason.
        return {
          isError: true,
          content: [{ type: "text", text: `Unknown timezone "${timezone}". Use an IANA name such as Asia/Karachi.` }],
        };
      }
      return {
        content: [{ type: "text", text: `${time} (${timezone})` }],
        structuredContent: { time, timezone },
      };
    },
  );

  return server;
}

// The handler is created once. It calls createServer for each request and serves /mcp.
export default {
  fetch: createMcpHandler(createServer),
} satisfies ExportedHandler<Env>;
