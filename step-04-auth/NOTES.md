# Step 04 NOTES

# Step 04 NOTES

Live /mcp URL: https://learn-mcp-step-04.techfemme.workers.dev/mcp

Defence video: https://youtu.be/jpBcCPVU13Y

## CIMD vs DCR

## CIMD vs DCR

- **CIMD:** the client ID is just a URL to the client's public metadata document. The server fetches that URL to verify it, so no registration is needed.
- **DCR:** the client has to register on the server to get a new client ID.

Claude and ChatGPT prefer CIMD. If the server doesn't support CIMD, they fall back to DCR.

## Why the 2026 spec prefers CIMD

1. DCR creates a new client record in D1 on every connection, which quickly fills it up. CIMD reuses the same URL, so no new record is created.
2. The CIMD URL lives on the app's own domain (like chatgpt.com), so nobody can pretend to be that app. With DCR, anyone can register a client with any name.

## Why the company comes from the token

The token is issued and checked by our own auth server, so it can't be faked. The model's `orgId` argument can be wrong, and a user can trick the model into sending another company's ID. So we never trust `orgId` from the model. Each company's data stays safe.


## Why we check the role inside list_company_members on every call

Hiding the tool from members' lists doesn't stop someone from calling it directly by its name. So the tool itself must check that the caller is an admin, and refuse members with a 403 error. We check on every call because roles can change: today's admin might be a member tomorrow.


## 401 vs 403

401 means the server does not know who you are. Sara's token expired, so she has to sign in again.

403 means the server knows who you are, but you don't have permission. For example, only admins can see the members list. Bilal was already signed in, but he could not see the members list because he was not an admin anymore. An admin has to make him an admin again.


## Why emails are not verified yet

 People can sign up with an email and password, but my server has no email sender yet. So it does not check that the email really belongs to them.

Risk: Bilal could sign up with Ali's email. The admin may think the account is Ali's and give Bilal access by mistake. Later, when the real Ali tries to sign up, it will say the email is already used, so he cannot make his account.

Fix later: The server can send a verification email with a link or code. Only the real Ali can open it, so the account should work only after that.

## Reflection
- What I learned: The server should not trust a user ID that comes from the user or from Claude. Same note ID but different address, so Bob cannot touch Alice's notes.
- What was hard and how I got past it: I could not sign in. It kept rejecting me, and I got nervous that the code might be broken. I asked Claude for help, and it suggested using another email. That worked.
- What I will learn next on my own: I still feel unsure about email verification and how a login session works inside. I will learn that next, inshaAllah.