import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-15",
		entrypoint: "src/index.ts",
		env: {
			// Step 04's own Workers KV namespace for notes (learn-mcp-step-04-notes),
			// so step 03 keeps its data while it is graded.
			NOTES: bindings.kv({ id: "fc18b7e4bab547a68bc1e7fe2fcaaed5" }),
			// Step 04's D1 database (learn-mcp-step-04-auth), used only for Better Auth's data:
			// users, sessions, OAuth clients and tokens, signing keys, companies and members.
			DB: bindings.d1({ id: "1fd98cba-e54c-4a83-bd3f-bf3bd9ba8331" }),
		},
	},
});
