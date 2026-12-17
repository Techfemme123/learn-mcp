import { bindings, defineConfig } from "cf/config";

// The deployed Worker's public origin, and the local dev server's (npm run dev).
const DEPLOYED_URL = "https://learn-mcp-step-04.techfemme.workers.dev";
const LOCAL_URL = "http://localhost:5173";

// A function config gets the mode: "development" for npm run dev, "test" for npm test,
// "production" when cf deploy builds the Worker.
export default defineConfig(({ mode }) => ({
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
			// The Worker's public origin. Better Auth builds its issuer (<origin>/api/auth) and
			// the MCP resource (<origin>/mcp) from it, and refuses sign-ins from any other origin.
			// It's set here by mode, not in .dev.vars: .dev.vars only fills in secret bindings,
			// so a text binding there would be ignored and local sign-in would fail.
			BETTER_AUTH_URL: bindings.text(mode === "development" || mode === "test" ? LOCAL_URL : DEPLOYED_URL),
			// Signs cookies and the OAuth flow. Set with cf workers secrets update, and in .dev.vars locally.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));
