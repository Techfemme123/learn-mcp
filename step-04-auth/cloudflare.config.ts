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
		},
	},
});
