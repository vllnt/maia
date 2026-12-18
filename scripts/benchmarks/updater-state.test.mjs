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
import process from "node:process";
import test from "node:test";

import { steps } from "./updater-state.mjs";

/**
 * A stand-in `maia` that logs each call's arguments and the mode and text of
 * the updater state file it would read. It answers `check` with a check
 * time, and `status` with an error body on standard error and exit 76, as a
 * Node's unknown outcome does.
 */
const STAND_IN = `#!/bin/sh
state="$HOME/.local/state/maia/profiles/default/update-state.json"
printf '%s | %s %s\\n' "$*" "$(stat -c %a "$state" 2>/dev/null)" "$(cat "$state" 2>/dev/null || echo none)" >> "$HOME/calls.log"
case "$*" in
  *"update check"*)
    echo '{"ok":true,"result":{"command":"node.update.check","result":{"checkedAt":"1970-01-01T00:00:00.000Z"}}}'
    exit 0 ;;
  *"update status"*)
    echo '{"ok":false,"error":{"code":"outcome_unknown","message":"Local request outcome unknown.","retryable":false}}' >&2
    exit 76 ;;
esac
echo '{"ok":true,"result":{}}'
`;

const LAST = 253_402_300_799_999;

/** A state file as the stand-in logs it: private to its owner, then its text. @param {object} state */
const logged = (state) => `600 ${JSON.stringify(state)}`;

/** The old steps' file, whose one time is `checkedAt`. @param {number} checkedAt */
const checkedAtOnly = (checkedAt) =>
  logged({
    available: { channel: "canary", checkedAt, version: "0.1.0" },
    nodes: {},
  });

/**
 * The bound steps' file: this Node's record and the web record, its six
 * times at `base` but for `changed`, a time at a path such as `web.live.at`.
 * @param {number} base @param {Readonly<Record<string, number>>} [changed]
 */
const timesAt = (base, changed = {}) => {
  /** @param {string} path */
  const at = (path) => changed[path] ?? base;
  return logged({
    available: {
      channel: "canary",
      checkedAt: at("available.checkedAt"),
      version: "0.1.0",
    },
    nodes: {
      "local|local|~/.maia|default": {
        busy: { since: at("nodes[local].busy.since"), version: "0.1.0" },
        reachedAt: at("nodes[local].reachedAt"),
        requested: { at: at("nodes[local].requested.at"), version: "0.1.0" },
      },
    },
    web: {
      failure: {
        at: at("web.failure.at"),
        attempts: 1,
        text: "The web app did not start.",
        version: "0.1.0",
      },
      live: { at: at("web.live.at"), version: "0.1.0" },
    },
  });
};

const READERS = /** @type {const} */ (["show", "check", "status"]);
const FIELDS = [
  "available.checkedAt",
  "nodes[local].busy.since",
  "nodes[local].reachedAt",
  "nodes[local].requested.at",
  "web.failure.at",
  "web.live.at",
];

/** Each bound file, then each file with one time past its bound, by step name and the file the stand-in must see. */
const BOUND_FILES = [
  ...[0, LAST].map(
    (time) =>
      /** @type {const} */ ([
        `with every time at ${String(time)}`,
        timesAt(time),
      ]),
  ),
  ...FIELDS.flatMap((field) =>
    /** @type {const} */ ([
      [-1, 0],
      [LAST + 1, LAST],
    ]).map(
      ([time, base]) =>
        /** @type {const} */ ([
          `with ${field} at ${String(time)}`,
          timesAt(base, { [field]: time }),
        ]),
    ),
  ),
];

/** Each call the stand-in must log, with the state file it saw. */
const CALLS = [
  `--json node update show | ${checkedAtOnly(LAST)}`,
  `--json node update check | ${checkedAtOnly(LAST)}`,
  `--json node update show | ${checkedAtOnly(1e20)}`,
  `--json node update check | ${checkedAtOnly(1e20)}`,
  ...BOUND_FILES.flatMap(([, file]) =>
    READERS.map((command) => `--json node update ${command} | ${file}`),
  ),
  `--json node update policy set manual --expected-revision 0 | ${checkedAtOnly(LAST)}`,
  `--json node update policy set notify --expected-revision 0 | ${checkedAtOnly(LAST)}`,
  "",
];

/** What the stand-in answers each command, as the runner records it. @type {Readonly<Record<"check" | "show" | "status", readonly unknown[]>>} */
const ANSWERS = {
  check: [0, undefined, "1970-01-01T00:00:00.000Z"],
  show: [0, undefined, undefined],
  status: [76, "outcome_unknown", undefined],
};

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

/** Each step the runner must make on the stand-in, with what it answered. */
const expectedSteps = () => [
  ["show on a valid state", ...ANSWERS.show],
  ["check on a valid state", ...ANSWERS.check],
  ["show with a check time past year 9999", ...ANSWERS.show],
  ["check with a check time past year 9999", ...ANSWERS.check],
  ...BOUND_FILES.flatMap(([about]) =>
    READERS.map((command) => [`${command} ${about}`, ...ANSWERS[command]]),
  ),
  ["policy set at the revision read", ...ANSWERS.show],
  ["policy set at that revision, now stale", ...ANSWERS.show],
];

void test("the runner shows and checks a valid then a corrupt owner-only state file, then shows, checks and reads the status of each bound file, even under umask 0002, and sets the policy twice at the revision read", async () => {
  const umask = process.umask(0o002);
  try {
    const { calls, made } = await steppedOnStandIn();
    assert.deepEqual(calls, CALLS);
    assert.deepEqual(
      made.map(({ name, outcome }) => [
        name,
        outcome.exit,
        outcome.code,
        outcome.checkedAt,
      ]),
      expectedSteps(),
    );
  } finally {
    process.umask(umask);
  }
});
