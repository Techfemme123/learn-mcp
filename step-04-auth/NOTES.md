# Step 04 NOTES

Live /mcp URL: (add after deploy)

## CIMD vs DCR

- **CIMD:** the client ID is just a URL to the client's public metadata document. The server fetches that URL to verify it, so no registration is needed.
- **DCR:** the client has to register on the server to get a new client ID.

Claude and ChatGPT prefer CIMD. If the server doesn't support CIMD, they fall back to DCR.

## Why the 2026 spec prefers CIMD

1. DCR creates a new client record in D1 on every connection, which quickly fills it up. CIMD reuses the same URL, so no new record is created.
2. The CIMD URL lives on the app's own domain (like chatgpt.com), so nobody can pretend to be that app. With DCR, anyone can register a client with any name.
