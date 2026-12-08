/**
 * The `code` api.ts gives a request that never got an answer. Minted by the client, not by the gateway, whose codes are upper-case names of its own; the prefix keeps the two apart.
 * Said by lib/api-error-text.ts, which re-exports it; a module of its own because api.ts names it and is loaded by every page, and the sentences it is said in are not.
 */
export const NETWORK_FAILURE = "CLIENT_NETWORK_FAILURE";
