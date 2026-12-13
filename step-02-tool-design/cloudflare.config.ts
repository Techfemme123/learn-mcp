import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		compatibilityDate: "2026-12-13",
		entrypoint: "src/index.ts",
		env: {
			// The notes' Workers KV namespace (learn-mcp-step-02-notes).
			NOTES: bindings.kv({ id: "0ff34f5eb49240708840868514019ce4" }),
		},
	},
});
