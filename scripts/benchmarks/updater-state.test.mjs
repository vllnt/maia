import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { steps } from "./updater-state.mjs";

/**
 * A stand-in `maia` that logs each call's arguments and the updater state
 * file it would read, and answers `check` with an error body on standard
 * error and exit 76, as a Node's unknown outcome does.
 */
const STAND_IN = `#!/bin/sh
state="$HOME/.local/state/maia/profiles/default/update-state.json"
printf '%s | %s\\n' "$*" "$(cat "$state" 2>/dev/null || echo none)" >> "$HOME/calls.log"
case "$*" in
  *"update check"*)
    echo '{"ok":false,"error":{"code":"outcome_unknown","message":"Local request outcome unknown.","retryable":false}}' >&2
    exit 76 ;;
esac
echo '{"ok":true,"result":{}}'
`;

/** The state file the runner writes before `show` and `check`. */
const FAR = JSON.stringify({
  available: { channel: "canary", checkedAt: 1e20, version: "0.1.0" },
  nodes: {},
});

/** Each call the stand-in must log, with the state file it saw. */
const CALLS = [
  "--json node update show | none",
  `--json node update show | ${FAR}`,
  `--json node update check | ${FAR}`,
  '--json node update policy set manual --expected-revision 0 | {"nodes":{}}',
  '--json node update policy set notify --expected-revision 0 | {"nodes":{}}',
  "",
];

/**
 * The runner's steps on a fixture whose `maia` is the stand-in, and the
 * calls it logged; the fixture's folder goes after.
 */
const steppedOnStandIn = async () => {
  const root = mkdtempSync(join(tmpdir(), "maia-updater-state-"));
  try {
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "maia"), STAND_IN, { mode: 0o700 });
    const fixture = /** @type {import("./measure-node.mjs").Guarded} */ (
      /** @type {unknown} */ ({
        bin,
        environment: { ["HOME"]: root, ["PATH"]: "/usr/bin:/bin" },
        repository: root,
        root,
      })
    );
    const made = await steps(fixture);
    const calls = readFileSync(join(root, "calls.log"), "utf8").split("\n");
    return { calls, made };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("the runner corrupts the state file before show and check, and sets the policy twice at the revision read", async () => {
  const { calls, made } = await steppedOnStandIn();
  assert.deepEqual(calls, CALLS);
  assert.deepEqual(
    made.map(({ name, outcome }) => [name, outcome.exit, outcome.code]),
    [
      ["show on a valid state", 0, undefined],
      ["show with a check time past year 9999", 0, undefined],
      ["check with a check time past year 9999", 76, "outcome_unknown"],
      ["policy set at the revision read", 0, undefined],
      ["policy set at that revision, now stale", 0, undefined],
    ],
  );
});
