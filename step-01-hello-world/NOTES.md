Live URL: https://learn-mcp-step-01.techfemme.workers.dev/mcp

# Step 01 — Hello World MCP server: notes

## What this server is

A small MCP server running on Cloudflare Workers. The `/mcp` endpoint has two read-only tools:

- `greet`: takes a `name` and returns a greeting
- `get_time`: takes a `timezone` (for example `Asia/Karachi`) and returns the current time there

## How to run it locally

```bash
npm install
npm run dev
```

The server starts at `http://localhost:8787/mcp`. To test it, open the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector
```

Connect to `http://localhost:8787/mcp`, then call `greet` and `get_time`.

## How to test it

```bash
npm run typecheck
npm test
```

`test/greet.test.ts` sends many `greet` calls at the same time and checks that each one gets its own name back. This shows that the server is stateless and doesn't mix up requests.

## How to deploy it

```bash
npx wrangler login
npm run deploy
```

After deploying:

1. Open the live URL in the MCP Inspector and call both tools.
2. Add the URL as a custom connector in Claude and in ChatGPT, and ask each one to greet me.
3. Screenshots: `claude.png` and `chatgpt.png` in this folder.

## Reflection

What I learned:

What was hard and how I got past it:

What I will learn next:
