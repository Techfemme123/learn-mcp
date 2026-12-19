import { bindings, defineConfig } from "cf/config";

// The deployed Worker's public origin, and the local dev server's (npm run dev).
const DEPLOYED_URL = "https://learn-mcp-step-05.techfemme.workers.dev";
const LOCAL_URL = "http://localhost:5173";

// A function config gets the mode: "development" for npm run dev, "test" for npm test,
// "production" when cf deploy builds the Worker.
export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-15",
		entrypoint: "src/index.ts",
		env: {
			// Still step 04's KV namespace (learn-mcp-step-04-notes): step 05 replaces the notes tools
			// with sales data on Neon, and this binding goes with them.
			NOTES: bindings.kv({ id: "fc18b7e4bab547a68bc1e7fe2fcaaed5" }),
			// Step 05's own D1 database (learn-mcp-step-05-auth), used only for Better Auth's data:
			// users, sessions, OAuth clients and tokens, signing keys, companies and members.
			DB: bindings.d1({ id: "df8b4f2e-535b-499d-b4a4-7ca5ce6bce85" }),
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
