export const INTEGRATION_AUTHORIZATION_SCHEMA_VERSION = 1;

/**
 * Every Node.js release a stored Pi RPC plan may name, oldest first. A new
 * plan names the last, the pinned release; an earlier one stays readable, and
 * its authorization can no longer start a process on the new interpreter. One
 * named type, so the declarations name it instead of repeating its releases.
 */
export type PiRpcStoredInterpreterVersion = "24.19.0" | "24.22.1" | "24.24.0";
