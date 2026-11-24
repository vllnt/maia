import assert from "node:assert/strict";
import test from "node:test";

import { suggestPaths, unknownPathMessage } from "./suggest.js";

/**
 * Every retired path from the slice-2 reorganization and where it went. The
 * inbox repeats the approval verbs on its own IDs, so its leaves rank first
 * for those three and the retired destination follows.
 */
const RETIRED: readonly (readonly [string, string])[] = [
  ["approve approval_1", "maia inbox approve"],
  ["approvals list", "maia session approval list"],
  ["deny approval_1", "maia inbox deny"],
  ["answer approval_1", "maia inbox answer"],
  ["turn send session_1", "maia session turn send"],
  ["turn wait turn_1", "maia session turn wait"],
  ["turn", "maia session turn"],
  ["interaction list p s", "maia session interaction list"],
  ["monitor", "maia node monitor"],
  ["recovery", "maia doctor"],
  ["node add host", "maia node install"],
  ["project add .", "maia project register"],
  ["provider list", "maia provider pool list"],
  ["connection signin c", "maia connection login start"],
  ["connection limit c", "maia connection capacity set"],
  ["integration codex plan", "maia integration plan codex"],
  [
    "integration claude-code apply plan_1",
    "maia integration apply claude-code",
  ],
  ["hold place-preview", "maia hold place"],
  ["container create-confirm", "maia container create"],
  ["session relocate plan s", "maia execution relocation plan"],
  ["session adopt-confirm adopt_1", "maia session adopt"],
  ["workspace repo add w .", "maia workspace repository attach"],
  ["presentation directory", "maia presentation workspace-directory show"],
  ["port renew lease_1", "maia port lease renew"],
];

void test("suggests the new path for every retired one, and never runs it", () => {
  assert.deepEqual(
    RETIRED.flatMap(([typed, expected]) =>
      suggestPaths(typed.split(" "))[0] === expected
        ? []
        : [`${typed}: ${suggestPaths(typed.split(" ")).join(", ")}`],
    ),
    [],
  );
  assert.ok(
    RETIRED.every(([typed]) => suggestPaths(typed.split(" ")).length <= 3),
  );
  assert.ok(
    suggestPaths(["approve", "approval_1"]).includes(
      "maia session approval approve",
    ),
  );
  assert.ok(
    suggestPaths(["deny", "approval_1"]).includes("maia session approval deny"),
  );
  assert.ok(
    suggestPaths(["answer", "approval_1"]).includes("maia session answer"),
  );
});

void test("names the unknown word, the suggestions, or what a group takes", () => {
  assert.equal(
    unknownPathMessage(["approve", "approval_1"]),
    "Unknown command 'approve'. Did you mean 'maia inbox approve', 'maia session approval approve'?",
  );
  assert.equal(
    unknownPathMessage(["session", "events"]),
    "'maia session events' takes a command: list.",
  );
  assert.equal(unknownPathMessage(["zzz"]), "Unknown command 'zzz'.");
  assert.equal(unknownPathMessage(["-v"]), "Unknown option '-v'.");
  assert.match(
    unknownPathMessage(["project", "frobnicate"]),
    /^Unknown command 'frobnicate'; 'maia project' takes: /u,
  );
});
