import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));

/** @param {unknown} value @returns {Record<string, unknown>} */
export const requireRecord = (value) => {
  assert.equal(typeof value, "object");
  assert.ok(value && !Array.isArray(value));
  return /** @type {Record<string, unknown>} */ (value);
};

/** Every workflow file, parsed. */
export const workflowFiles = () => {
  const directory = join(repositoryRoot, ".github/workflows");
  return readdirSync(directory)
    .filter((file) => /\.ya?ml$/u.test(file))
    .map((file) => ({
      file,
      parsed: requireRecord(
        parse(readFileSync(`${directory}/${file}`, "utf8")),
      ),
    }));
};

/**
 * Inline, so it runs no code from the checkout: publish checks out the
 * release commit, and a local action from that tree would let it run. One
 * line, as ci.yml repeats it in every job under its size limit.
 */
export const nodeWriteAccessStep = {
  name: "Remove group and other write access from Node.js",
  run: 'n="$(realpath "$(type -P node)")" && [[ $n == "${RUNNER_TOOL_CACHE:?}"/?*/bin/node ]] && chmod -R go-w "${n%/bin/node}"',
  "timeout-minutes": 1,
};
