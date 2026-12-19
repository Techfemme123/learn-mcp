import { classifyHost } from "@better-auth/core/utils/host";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// How long we wait for a client's metadata document before giving up.
const TIMEOUT_MS = 5_000;

/**
 * Fetches a Client ID Metadata Document (and a CIMD client's jwks_uri) from a Worker.
 *
 * A client_id that is a URL makes our server fetch that URL, so a bad client could try
 * to point it at something internal (server-side request forgery, SSRF). Better Auth's
 * own transport (`@better-auth/cimd/node`) defends against that with Node's DNS and
 * socket APIs, which Workers don't offer. A Worker has no private network to reach
 * (no VPC or Tunnel bindings in this step) and Cloudflare refuses fetches to IP
 * addresses, so here we check what we can see before fetching:
 *   - HTTPS only, no user name or password in the URL;
 *   - the host must be a public DNS name (no IP literal, localhost or private name);
 *   - redirects are never followed: a 3xx comes back to the CIMD plugin, which rejects
 *     it, except 304 Not Modified, which it uses to revalidate a cached document.
 */
export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());

  if (url.protocol !== "https:") throw new Error("Client metadata must be fetched over HTTPS.");
  if (url.username || url.password) throw new Error("Client metadata URLs must not contain credentials.");

  const host = classifyHost(url.hostname);
  if (host.literal !== "fqdn" || host.kind !== "public") {
    throw new Error(`Refusing to fetch client metadata from a non-public host (${host.kind}).`);
  }

  // Respect the plugin's own abort signal and add our timeout on top of it.
  const signals = [AbortSignal.timeout(TIMEOUT_MS), init?.signal].filter((s): s is AbortSignal => Boolean(s));

  return fetch(input instanceof Request ? input : url, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.any(signals),
  });
};
