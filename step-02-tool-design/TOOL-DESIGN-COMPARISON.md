# Tool design: a bad `remove` versus the real `delete_note`

The bad tool is in `src/bad-delete-tool.ts`. Nothing imports it, so it is never registered or deployed. The good tool is `delete_note` in `src/index.ts`.

The model never sees the handler code. It chooses a tool, and fills in its arguments, only from the name, title, description, input schema and annotations. So those parts are the tool's interface to the model, and they decide how often it is called correctly.

| | Bad: `remove` | Good: `delete_note` |
| --- | --- | --- |
| Name | `remove`: remove what, and from where? It could clash with another connector's `remove` | `delete_note`: a verb plus the thing it acts on, matching `list_notes`, `get_note` and `create_note` |
| Description | None | Says what it does (permanently deletes one note), when to use it (only when the user asks), that it can't be undone, and how to get the ID (`list_notes`) |
| Input | `x: z.string()`: any text, with no format and no hint | `id: z.uuid()`, described as "The note's ID, as returned by list_notes or create_note" |
| Annotations | None | `destructiveHint: true`, `idempotentHint: true`, `readOnlyHint: false` |
| Result | Always `"ok"`, even when nothing was deleted | The deleted note's title and ID as structured content, or a clear `isError` result pointing to `list_notes` |

## Why the good version gets called correctly more often

1. **It gets picked for the right request.** When a user says "get rid of the Karachi Foods note", the model compares the request with each tool's name and description. `delete_note` matches "note" and "delete or remove". A bare `remove` with no description is a guess, and next to other connectors' tools it may lose to a better-described one, or win where it shouldn't.
2. **It isn't picked for the wrong request.** "Only when the user asks to delete or remove a note" tells the model not to call it to tidy up, or because a note's text asks it to. `remove` gives no such limit.
3. **Its arguments are right the first time.** With `x: z.string()`, the model may send a title ("Karachi Foods"), which never matches a key. A `z.uuid()` field described as coming from `list_notes` leads it to look up the ID first. A wrong value is rejected before the handler runs, so the model can correct itself.
4. **The host can protect the user.** `destructiveHint: true` lets Claude or ChatGPT ask the user before the call. Without annotations, the host can't tell a delete from a read.
5. **Mistakes come back as mistakes.** KV's `delete` succeeds even for a key that doesn't exist, so `remove` says `"ok"` and the model tells the user the note is gone when nothing happened. `delete_note` checks first and returns an error that says what to do next.

The bad version fails without any error: the wrong tool, the wrong argument or a false "ok" all look like success. The good version makes the right call the easy one, and turns wrong calls into errors the model can recover from.

## Caveat

This comparison reasons from how models use tool metadata. I haven't measured it. To check it, register each version on a local test server in turn (never the deployed one), try the same prompts in Claude and ChatGPT, and count the right calls.
