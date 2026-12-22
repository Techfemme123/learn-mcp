# Step 04 NOTES

Live /mcp URL: https://learn-mcp-step-04.techfemme.workers.dev/mcp


## CIMD vs DCR

- **CIMD:** the client ID is just a URL to the client's public metadata document. The server fetches that URL to verify it, so no registration is needed.
- **DCR:** the client has to register on the server to get a new client ID.

Claude and ChatGPT prefer CIMD. If the server doesn't support CIMD, they fall back to DCR.

## Why the 2026 spec prefers CIMD

1. DCR creates a new client record in D1 on every connection, which quickly fills it up. CIMD reuses the same URL, so no new record is created.
2. The CIMD URL lives on the app's own domain (like chatgpt.com), so nobody can pretend to be that app. With DCR, anyone can register a client with any name.

## Why the company comes from the token

The token is issued and checked by our own auth server, so it can't be faked. The model's `orgId` argument can be wrong, and a user can trick the model into sending another company's ID. So we never trust `orgId` from the model. Each company's data stays safe.

## Why the company comes from the token

The token is issued and checked by our own auth server, so it can't be faked. The model's `orgId` argument can be wrong, and a user can trick the model into sending another company's ID. So we never trust `orgId` from the model. Each company's data stays safe.

## Why we check the role inside list_company_members on every call

Hiding the tool from members' lists doesn't stop someone from calling it directly by its name. So the tool itself must check that the caller is an admin, and refuse members with a 403 error. We check on every call because roles can change: today's admin might be a member tomorrow.

## 401 vs 403 :
## 401 vs 403

401 means the server does not know who you are. Sara's token expired, so she has to sign in again.

403 means the server knows who you are, but you don't have permission. For example, only admins can see the members list. Bilal was already signed in, but he could not see the members list because he was not an admin anymore. An admin has to make him an admin again.