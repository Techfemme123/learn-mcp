// A deliberately BAD version of delete_note, for comparison only (see TOOL-DESIGN-COMPARISON.md).
//
// Nothing imports this file, so the tool is never registered on the server and is never
// bundled or deployed. It lives in src/ only so `npm run typecheck` keeps it compiling.
// Do not register it: it can delete the wrong note with no warning.

import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

export function registerBadDeleteTool(server: McpServer) {
  server.registerTool(
    // Flaw 1, vague name: remove what? A note, a tag, a user? It also collides with any other
    // connector's "remove" tool in the same conversation.
    "remove",
    {
      // Flaw 2, no title and no description: the model has only the name to go on, so it can't
      // tell when to call this tool, when not to, or that the deletion is permanent.

      // Flaw 3, loose schema: "x" could be an ID, a title or a sentence, with no format, no length
      // limit and no .describe(), so the model guesses what to send.
      inputSchema: z.object({ x: z.string() }),

      // Flaw 4, no annotations: the host isn't told this is destructive, so it has no reason to
      // ask the user to confirm before the call.
    },
    async ({ x }) => {
      // Flaw 5, silent result: KV delete succeeds even when the key doesn't exist, so a wrong
      // guess for "x" still returns "ok", and the model reports success for a note it never found.
      await env.NOTES.delete("note:" + x);
      return { content: [{ type: "text" as const, text: "ok" }] };
    },
  );
}
