import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		compatibilityDate: "2026-12-14",
		entrypoint: "src/index.ts",
		env: {
			// Step 03's own Workers KV namespace for notes (learn-mcp-step-03-notes),
			// so step 02 keeps its data while it is graded.
			NOTES: bindings.kv({ id: "c3b6e182b911495a9f8f563241f4ab6e" }),
		},
	},
});
