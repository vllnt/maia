/**
 * The prefix of every Node environment variable a webhook may sign with. A
 * name is this prefix and then 1 to 43 characters of `[A-Z0-9_]`: the schema
 * beside this file refuses any other name, and the Node reads no other
 * variable for a webhook, so a webhook can never use the Node's own variables
 * as a key. This file imports nothing, so the environment-variable lint reads
 * the prefix from here too.
 */
export const WEBHOOK_SECRET_ENV_PREFIX = "MAIA_WEBHOOK_SECRET_";

/**
 * The fewest bytes the value of a signing variable holds. The Node never signs
 * with a shorter value: the delivery settles as it does for a missing one, so
 * nobody can test guesses against a short secret.
 */
export const MIN_WEBHOOK_SECRET_BYTES = 32;
