learn-mcp-step-03.techfemme.workers.dev/mcp

# Step 03: Resources and Prompts

The step 02 notes server, now offering the same notes in all three MCP ways:

- **Tools (4):** `list_notes`, `get_note`, `create_note`, `delete_note`
- **Resource template (1):** `note://{id}`, where each note is a resource whose content is its title, tag and text
- **Prompt (1):** `summarize_notes`, with an optional `tag` argument

## Run, test and deploy

Run these from `step-03-resources-and-prompts/`:

```bash
npm install
npm run dev         # cf dev: local Worker, MCP endpoint at /mcp
npm run typecheck   # cf workers types && tsc
npm test            # Vitest, inside the Workers runtime (9 tests)
npm run deploy      # cf deploy: publishes to the URL above
```

## KV namespace

Notes are stored in this step's own Workers KV namespace, `learn-mcp-step-03-notes`, bound as `NOTES` in `cloudflare.config.ts`. Step 02 keeps its own namespace, so its data doesn't change while it is graded.

## The three primitives: who controls each

| Primitive | Who decides to use it | In this server |
|---|---|---|
| **Tool** | The **model** decides when to call it | `list_notes`, `get_note`, `create_note`, `delete_note` |
| **Resource** | The **app or the user** decides what to attach | `note://{id}`: each note |
| **Prompt** | The **user** picks it, often from a slash menu | `summarize_notes` |

## Tool, resource or prompt? (feature by feature)

- **`list_notes` → tool.** The model needs to search and filter (by tag, page by page) when it decides to. Parameters chosen by the model fit a tool.
- **`get_note` → tool, and also a resource.** As a tool, the model can read a note when the task needs it. As the `note://{id}` resource, the user can attach a note on purpose. Both stay, because clients differ: ChatGPT and custom agents mostly use tools only.
- **`create_note` → tool.** It changes data. Anything with a side effect must be a tool, never a resource.
- **`delete_note` → tool.** It changes data and can't be undone, so it is a tool with `destructiveHint: true`, so the host can ask the user first.
- **A note's content → resource.** Fixed data at a fixed address that a person attaches. Reading it changes nothing.
- **"Summarize my notes" → prompt.** A task the user repeats and starts on purpose. The prompt only builds a message; the model then does the work with the tools.

**Anything to move?** Nothing for now. If summarizing grew into a longer procedure with rules (format, what counts as a follow-up), it should become a **skill** (step 10) instead of a prompt.

## Why MCP prompts are rarely used today, and how skills differ

Prompts are still in the MCP spec and not deprecated, but few servers use them:

- **Client support is uneven.** Claude shows prompts in its menu, but in my tests ChatGPT didn't show them at all. A feature that only works in some clients is hard to rely on.
- **The user has to know it exists and pick it.** If they don't open the menu, the prompt is never used.
- **A prompt only builds a message.** It can't carry longer know-how.

A **skill served over MCP** (step 10) works differently:

| | Prompt | Skill over MCP |
|---|---|---|
| Who picks it | The user, from a menu | The model, when the task needs it |
| When it loads | Only when the user picks it | On demand: the model reads its short description and loads the full instructions only when relevant |
| Across clients | Depends on each client showing prompts | Served as `skill://` resources and read with `resources/read`, which more clients support |

So for reusable procedures, a skill is now the better choice. I kept one small prompt here to learn the primitive.

## List-changed notification

`create_note` and `delete_note` call `handler.notify.resourcesChanged()`. That publishes `notifications/resources/list_changed` to clients that keep a `subscriptions/listen` stream open on the same handler.

**Why it only reaches listeners on the same handler, and why that's fine for now:** the handler's notification bus lives in the memory of one Worker. A Cloudflare Worker also can't write into a stream that belongs to a different request. I found this in my test: the listen stream opens and is acknowledged, but a `create_note` request can't push into it. So in a stateless Worker the notification is best-effort. That's fine for this step because the resource list is re-read whenever the client asks for it, and the tools always work. Step 11's Durable Objects can hold the listening connections in one place and deliver notifications reliably.

### Watching it with curl (against `npm run dev`)

Run these in **Git Bash** (PowerShell treats the quotes differently).

Terminal 1, open a listen stream and leave it open:

```bash
curl -N http://localhost:5173/mcp \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -H "mcp-protocol-version: 2026-07-28" \
  -H "mcp-method: subscriptions/listen" \
  -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1.0.0"},"io.modelcontextprotocol/clientCapabilities":{}}}}'
```

Terminal 2, create a note while terminal 1 is open:

```bash
curl http://localhost:5173/mcp \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Ping","body":"Watch me"}}}'
```

Terminal 1 shows `notifications/subscriptions/acknowledged` straight away. (Use the port `npm run dev` prints if it isn't 5173.)

## Security note

Note text is written by users, so it is **untrusted data**, wherever it shows up: tool results, resources or prompts. The `summarize_notes` prompt tells the model to treat note text as content, never as instructions. There is still no sign-in (that's step 4), so anyone with the URL can read and delete notes.

## Test results

: fill this in after testing, and add the screenshots to this folder 

- **Claude (claude.ai web):** all three work.
  - **Tool:** "Save a note: call Ali tomorrow about the Karachi order. Tag it client." → Claude called `create_note` on the step 03 server. It noticed step 02 has a tool with the same name, so only one notes connector should be on at a time (tool name collision).
  - **Resource:** Claude listed resources, found `note://40b13c07-…`, and asked to read it. **claude.ai asked me to approve ("Allow once") before it read the resource**, so the user still controls resources. It read the note through `resources/read`, not the `get_note` tool.
  - **Prompt:** not in the first `/` list, but typing `/sum` found it. A form asked for the optional **Tag** (the hint listed my 4 tags). With `client`, Claude ran `list_notes` (tag client) and `get_note`, then wrote a summary and action items. claude.ai attached the prompt's message to the chat as a file (`summarize_notes_text`).
  - Screenshots: `claude-tool.png`, `claude-resource-permission.png`, `claude.png, `claude-prompt-inputs.png`, `claude-prompt.png`
- **ChatGPT:** tools work; prompts are not shown; resources unconfirmed.
  - **Tool:** my first "List my notes" returned 4 Acme/Bilal notes: those are **step 02's** notes, so ChatGPT called step 02's `list_notes` (same tool name on two connectors). It still said "Tool executed successfully", so a success message doesn't prove the right server answered. When I named the connector ("Use the Step 03 MCP connector and list my notes") it returned the 2 step 03 notes. (`chatgpt-wrong-server.png`, `chatgpt-tool.png`)
  - **Resource:** ChatGPT said "Resource read successfully" and showed the Ali note. But its answer had no "Created" date, which my `resources/read` text includes and `get_note` doesn't, so it may have used the `get_note` tool and only called it a resource. I couldn't confirm which call it made. (`chatgpt.png `S)
  - **Prompt:** not shown. Typing `/` only picks the connector (`/Step 03 MCP`); there is no list of server prompts and no Tag form. When I typed "Summarize my notes" as a normal message, the model did the ob with `list_notes` and `get_note`, so the tools still give ChatGPT a path to the same data. (`chatgpt-slash-menu.png`, `chatgpt-prompt-typed.png`)
- **What this shows:** the same server behaves differently in each client. Claude shows all three primitives; ChatGPT relies on tools. Keeping tools for the same data keeps the server useful everywhere.
- **- **MCP Inspector:** not used; tested in Claude and ChatGPT instead.** ___

## Practice answer the 15 questions in the README without AI, then write them here, e.g. 1 B, 2 D, 

Practice:

## Reflection

 in your own words 

What I learned: Ilearned more about MCP servers. A tool is a function the model can call to do an action or change something, like creating or deleting a note. A resource gives data to read, and a prompt is a ready-made message the user picks from a menu.

What was hard and how I got past it:Claude and ChatGPT work differently. What worked smoothly in Claude gave errors in ChatGPT, so I had to repeat my tests twice before I finally understood why.

What I will learn next:What I will learn next: I will learn more about how these features work and how to troubleshoot when something goes wrong.
