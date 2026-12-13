https://learn-mcp-step-02.techfemme.workers.dev/mcp

# Step 02: Tool design

A remote MCP server with four notes tools: `list_notes`, `get_note`, `create_note` and `delete_note`.

## Run, test and deploy

Run these from `step-02-tool-design/`:

```bash
npm install
npm run dev         # cf dev: local Worker, MCP endpoint at /mcp
npm run typecheck   # cf workers types && tsc
npm test            # Vitest, inside the Workers runtime
npm run deploy      # cf deploy: publishes to the URL above
```

To try it locally, point the MCP Inspector at the local `/mcp` URL that `npm run dev` prints.

## KV namespace

Notes are stored in Workers KV, in the namespace `learn-mcp-step-02-notes` (ID `0ff34f5eb49240708840868514019ce4`), bound as `NOTES` in `cloudflare.config.ts`. Each note is saved under `note:<id>`, with its title, tag and creation date also kept as key metadata, so listing doesn't read every note's text. KV can be up to a minute stale, so a change may take a moment to show.

There is no sign-in yet (that is step 4), so anyone with the URL can read and delete notes. Don't store anything private.

## Test results

Five prompts worded as a user would say them, without naming any tool:

- **Claude:** picked the right tool for all 5 prompts, and asked before deleting.
- **ChatGPT:** needed one nudge the first time, then worked.

## Reflection

What I learned: I learned to read MCP files, and how to make a good tool and fix a bad one.
What was hard and how I got past it: Finding my mistakes was difficult. I had to repeat things many times before asking Claude.
What I will learn next: I will learn to deploy and practice making variables.
