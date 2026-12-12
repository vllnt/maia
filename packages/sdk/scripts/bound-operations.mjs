import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";

/**
 * Writes `src/call/bound-operations.ts` from the protocol feature registry:
 * each operation whose descriptor binds the typed call (`sdk.operation` is
 * `"call"`) and its idempotency, in registry order. The SDK build runs it
 * before it compiles, so a client bundles this table and never the
 * descriptors. It reads the registry the SDK compiles against, the built
 * `@maiaos/protocol/feature-registry`, never protocol source or the catalog
 * lock.
 *
 * Exit 0 when the committed table already matches. Exit 1 after rewriting a
 * missing or stale one, so a build cannot pass on a table the registry no
 * longer produces: commit the rewritten file.
 */

const target = fileURLToPath(
  new URL("../src/call/bound-operations.ts", import.meta.url),
);

/** @param {typeof MAIA_FEATURE_OPERATIONS} operations @returns {string} */
const render = (operations) => {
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
    " * `scripts/bound-operations.mjs` when the SDK builds; do not edit it.",
    " */",
    "export const CALL_BOUND_OPERATIONS = [",
    ...rows,
    "] as const;",
    "",
  ].join("\n");
};

/** @param {string} path @returns {string | undefined} */
const readCurrent = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const expected = render(MAIA_FEATURE_OPERATIONS);
if (readCurrent(target) !== expected) {
  writeFileSync(target, expected);
  console.error(
    "packages/sdk/src/call/bound-operations.ts did not match the protocol registry; the build rewrote it. Commit the rewritten file and build again.",
  );
  process.exitCode = 1;
}
