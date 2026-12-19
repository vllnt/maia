import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

/**
 * Generates `src/call/bound-operations.ts` from the protocol feature registry:
 * each operation whose descriptor binds the typed call (`sdk.operation` is
 * `"call"`) and its idempotency, in registry order, so a client bundles this
 * table and never the descriptors. It reads the registry the SDK compiles
 * against, the built `@maiaos/protocol/feature-registry`, never protocol
 * source or the catalog lock.
 *
 * Usage: bound-operations.mjs --check | --write
 *
 * `--check` (the SDK build) writes nothing: exit 0 when the committed table
 * matches, exit 1 when the table is missing or stale. `--write` (`pnpm pins:write`)
 * rewrites the table; the same registry always yields the same bytes.
 */

const TABLE = "packages/sdk/src/call/bound-operations.ts";

/**
 * @typedef {{
 *   readonly method: string,
 *   readonly policy: { readonly idempotency: string },
 *   readonly sdk: false | { readonly operation: string },
 * }} RegistryOperation
 */

/** @param {ReadonlyArray<RegistryOperation>} operations @returns {string} */
export const renderBoundOperations = (operations) => {
  const rows = operations
    .filter(({ sdk }) => sdk !== false && sdk.operation === "call")
    .map(
      ({ method, policy }) =>
        `  [${JSON.stringify(method)}, ${JSON.stringify(policy.idempotency)}],`,
    );
  return [
    "/**",
    " * Each operation whose descriptor binds the typed call and its idempotency,",
    " * in registry order. Generated from `@maiaos/protocol/feature-registry` by",
    " * `scripts/bound-operations.mjs --write` (`pnpm pins:write`); do not edit it.",
    " */",
    "export const CALL_BOUND_OPERATIONS = [",
    ...rows,
    "] as const;",
    "",
  ].join("\n");
};

/** The committed table, or "" when reading it fails. @param {string} path */
const readCurrent = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/**
 * Compares the table at `target` with the registry's, and with `--write`
 * rewrites it. `--check` never writes.
 *
 * @param {{
 *   readonly mode: "--check" | "--write",
 *   readonly operations: ReadonlyArray<RegistryOperation>,
 *   readonly target: string,
 * }} input
 * @returns {0 | 1}
 */
export const syncBoundOperations = ({ mode, operations, target }) => {
  const expected = renderBoundOperations(operations);
  if (mode === "--write") {
    if (readCurrent(target) !== expected) writeFileSync(target, expected);
    return 0;
  }
  if (readCurrent(target) === expected) return 0;
  console.error(
    `${TABLE} is missing or does not match the protocol registry: run \`pnpm pins:write\` and commit the file.`,
  );
  return 1;
};

const entry = process.argv[1];
if (
  typeof entry === "string" &&
  resolve(entry) === fileURLToPath(import.meta.url)
) {
  const mode = process.argv.slice(2).join(" ");
  if (mode === "--check" || mode === "--write") {
    const { MAIA_FEATURE_OPERATIONS } =
      await import("@maiaos/protocol/feature-registry");
    process.exitCode = syncBoundOperations({
      mode,
      operations: MAIA_FEATURE_OPERATIONS,
      target: fileURLToPath(
        new URL("../src/call/bound-operations.ts", import.meta.url),
      ),
    });
  } else {
    console.error("Usage: bound-operations.mjs --check | --write");
    process.exitCode = 1;
  }
}
