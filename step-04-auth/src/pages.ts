import { PAGES } from "./auth-config";

// The small pages a user sees while Claude or ChatGPT signs them in. Better Auth sends the
// browser here with a *signed* query string (the original authorize request plus "sig").
// Each page posts that query back as oauth_query, and Better Auth resumes the OAuth flow,
// answering { redirect: true, url } with the next stop: another page or the AI app.
//
// The scripts never build HTML from data: they set textContent, so a client name or an
// error message can't inject markup. A per-response nonce in the CSP blocks any other script.

const shared = `
const oauthQuery = location.search.slice(1);
const errorBox = document.getElementById("error");

async function post(path, body) {
  errorBox.textContent = "";
  const response = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, oauth_query: oauthQuery || undefined }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error_description || "Something went wrong. Please try again.");
  return data;
}

function follow(data, fallback) {
  if (data && data.redirect && data.url) location.href = data.url;
  else document.querySelector("main").textContent = fallback;
}

function showError(error) { errorBox.textContent = error.message; }
`;

const signIn = `
document.getElementById("sign-in").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  try {
    follow(await post("/sign-in/email", { email: form.get("email"), password: form.get("password") }),
      "You're signed in. You can close this tab.");
  } catch (error) { showError(error); }
});

document.getElementById("sign-up").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  try {
    follow(await post("/sign-up/email", { name: form.get("name"), email: form.get("email"), password: form.get("password") }),
      "Your account is ready. You can close this tab.");
  } catch (error) { showError(error); }
});
`;

const selectCompany = `
const list = document.getElementById("companies");
fetch("/api/auth/organization/list")
  .then((response) => response.ok ? response.json() : Promise.reject(new Error("Please sign in again.")))
  .then((companies) => {
    for (const company of companies) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = company.name;
      button.addEventListener("click", async () => {
        try {
          await post("/organization/set-active", { organizationId: company.id });
          follow(await post("/oauth2/continue", { postLogin: true }), "Done. You can close this tab.");
        } catch (error) { showError(error); }
      });
      list.append(button);
    }
  })
  .catch(showError);
`;

const consent = `
const params = new URLSearchParams(location.search);
let client = params.get("client_id") || "An app";
try { client = new URL(client).host; } catch {}
document.getElementById("client").textContent = client;
const scopes = document.getElementById("scopes");
for (const scope of (params.get("scope") || "").split(" ").filter(Boolean)) {
  const item = document.createElement("li");
  item.textContent = scope;
  scopes.append(item);
}
for (const [id, accept] of [["allow", true], ["deny", false]]) {
  document.getElementById(id).addEventListener("click", async () => {
    try { follow(await post("/oauth2/consent", { accept }), "Done. You can close this tab."); }
    catch (error) { showError(error); }
  });
}
`;

const bodies: Record<string, { title: string; html: string; script: string }> = {
  [PAGES.signIn]: {
    title: "Sign in to Stockroom",
    html: `
      <h1>Sign in to Stockroom</h1>
      <form id="sign-in">
        <label>Email <input name="email" type="email" autocomplete="username" required></label>
        <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
        <button>Sign in</button>
      </form>
      <h2>New here? Create an account</h2>
      <form id="sign-up">
        <label>Name <input name="name" autocomplete="name" required maxlength="80"></label>
        <label>Email <input name="email" type="email" autocomplete="email" required></label>
        <label>Password (12 or more characters) <input name="password" type="password" autocomplete="new-password" minlength="12" required></label>
        <button>Create account</button>
      </form>`,
    script: signIn,
  },
  [PAGES.selectCompany]: {
    title: "Choose a company",
    html: `
      <h1>Which company is this connection for?</h1>
      <p>The app will only see this company's data. To use another company, connect again.</p>
      <div id="companies"></div>`,
    script: selectCompany,
  },
  [PAGES.consent]: {
    title: "Allow access?",
    html: `
      <h1>Allow <span id="client"></span> to use Stockroom as you?</h1>
      <p>It asks for:</p>
      <ul id="scopes"></ul>
      <button id="allow">Allow</button>
      <button id="deny" class="secondary">Deny</button>`,
    script: consent,
  },
};

/** The sign-in page for a path, or null if the path isn't one of them. */
export function renderPage(pathname: string): Response | null {
  const page = bodies[pathname];
  if (!page) return null;
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title}</title>
<style nonce="${nonce}">
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1f2328; }
  label { display: block; margin: .75rem 0; }
  input { display: block; width: 100%; padding: .5rem; margin-top: .25rem; box-sizing: border-box; }
  button { padding: .55rem 1rem; margin: .5rem .5rem 0 0; cursor: pointer; }
  #companies button { display: block; width: 100%; text-align: left; }
  .secondary { background: none; }
  #error { color: #b42318; min-height: 1.5rem; }
</style>
</head>
<body>
<main>${page.html}
  <p id="error" role="alert"></p>
</main>
<script nonce="${nonce}">${shared}${page.script}</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      // Only our own nonce-tagged script and style run, fetch() may only call this Worker,
      // and no other site can frame the page to trick a user into clicking Allow.
      "content-security-policy":
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; ` +
        `connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
