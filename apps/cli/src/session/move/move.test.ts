import assert from "node:assert/strict";
import test from "node:test";

import type { LeafRunner } from "../../command-tree/index.js";
import { makeCli } from "../../index.js";

import { runSessionMove } from "./index.js";
import {
  finalText,
  header,
  movedId,
  projectId,
  sourceId,
  workspaceId,
} from "./testing/records.js";
import { envelope, execute, movedLabels, writes } from "./testing/runs.js";
import { world } from "./testing/world.js";

/** The command this file runs, spelled here because the CLI qualification check reads one file at a time. */
const MOVE = [
  "session",
  "move",
  sourceId,
  "--to-node",
  "worker",
  "--project",
  projectId,
] as const;

const move = (
  fleet: ReturnType<typeof world>,
  argv: readonly string[],
  stdin?: string,
) => execute(makeCli(fleet.resolver), argv, stdin);

void test("the move's own context type fits the CLI's context", () => {
  const runner: LeafRunner = runSessionMove;
  assert.equal(typeof runner, "function");
});

void test("previews the move with reads alone on --dry-run", async () => {
  const fleet = world({ turnText: finalText });
  const { code, stdout } = await move(fleet, ["--json", ...MOVE, "--dry-run"]);
  assert.equal(code, 0);
  const { result } = envelope(stdout);
  assert.equal(result.command, "session.move.preview");
  assert.deepEqual(result.result.target, {
    node: "worker",
    projectId,
    workspaceId,
  });
  assert.deepEqual(result.result.summary, {
    bytes: new TextEncoder().encode(finalText).byteLength,
    from: "turn",
  });
  assert.deepEqual(result.result.labels, movedLabels);
  assert.equal(result.result.started, true);
  assert.equal(result.result.carries, "summary");
  assert.equal("worktree" in result.result, false);
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.created.size, 0);
});

void test("pins the source revision a preview printed and refuses a Session that moved on", async () => {
  const fleet = world({ turnText: finalText });
  const preview = await move(fleet, ["--json", ...MOVE, "--dry-run"]);
  assert.deepEqual(envelope(preview.stdout).result.result.source, {
    node: "local",
    revision: "7",
    sessionId: sourceId,
  });
  const previewed = fleet.calls.length;
  const stale = await move(fleet, [
    "--json",
    ...MOVE,
    "--yes",
    "--expected-revision",
    "6",
  ]);
  assert.equal(stale.code, 75);
  assert.equal(
    (JSON.parse(stale.stderr) as { error: { code: string } }).error.code,
    "storage_conflict",
  );
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.calls.slice(previewed).includes("worker plan"), false);
  const pinned = await move(fleet, [
    ...MOVE,
    "--yes",
    "--expected-revision",
    "7",
    "--command-id",
    "pin-1",
  ]);
  assert.equal(pinned.code, 0);
  assert.deepEqual(writes(fleet.calls), [
    "worker session.create pin-1",
    `local session.archive ${sourceId} pin-1.archive 7 Moved to worker:${movedId}`,
    "worker run pin-1",
  ]);
});

void test("creates the Session on the target and archives the source", async () => {
  const fleet = world({ turnText: finalText });
  const { code, stdout } = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(code, 0);
  const { ok, result } = envelope(stdout);
  assert.equal(ok, true);
  assert.deepEqual(result, {
    command: "session.move",
    result: {
      archived: true,
      carries: "summary",
      source: { node: "local", sessionId: sourceId },
      started: true,
      target: { node: "worker", sessionId: movedId },
    },
  });
  const [create, archive, run] = writes(fleet.calls);
  const key = /^worker session\.create (\S+)$/u.exec(create ?? "")?.[1];
  assert.ok(key);
  assert.equal(
    archive,
    `local session.archive ${sourceId} ${key}.archive 7 Moved to worker:${movedId}`,
  );
  assert.equal(run, `worker run ${key}`);
  const [input] = fleet.planned;
  assert.equal(input?.projectId, projectId);
  assert.equal(input?.split, "whole");
  assert.deepEqual(input?.session, {
    executor: "codex-cli",
    labels: movedLabels,
  });
  assert.equal(input?.text, `${header}${finalText}`);
  assert.deepEqual(fleet.recorded, []);
});

void test("--confirm-stdin applies the piped preview of this very move", async () => {
  const fleet = world({ turnText: finalText });
  const preview = await move(fleet, ["--json", ...MOVE, "--dry-run"]);
  assert.deepEqual(writes(fleet.calls), []);
  const confirmed = await move(
    fleet,
    ["--json", ...MOVE, "--confirm-stdin"],
    preview.stdout,
  );
  assert.equal(confirmed.code, 0, confirmed.stderr);
  assert.equal(envelope(confirmed.stdout).result.command, "session.move");
  assert.equal(writes(fleet.calls).length, 3);
});

void test("--confirm-stdin refuses a preview that is not this move's now, before any write", async () => {
  const fleet = world({ turnText: finalText });
  const previewed = await move(fleet, ["--json", ...MOVE, "--dry-run"]);
  const preview = envelope(previewed.stdout);
  const changed = JSON.stringify({
    ...preview,
    result: {
      ...preview.result,
      result: { ...preview.result.result, started: false },
    },
  });
  const refused = await move(
    fleet,
    ["--json", ...MOVE, "--confirm-stdin"],
    changed,
  );
  assert.equal(refused.code, 64);
  assert.match(
    refused.stderr,
    /The piped preview is not this move's preview now/u,
  );
  const empty = await move(fleet, [...MOVE, "--confirm-stdin"], "{}");
  assert.equal(empty.code, 64);
  assert.deepEqual(writes(fleet.calls), []);
});

void test("--confirm-stdin and --summary-stdin each read standard input, so they refuse each other", async () => {
  const fleet = world({ turnText: finalText });
  const both = await move(
    fleet,
    [...MOVE, "--confirm-stdin", "--summary-stdin"],
    "{}",
  );
  assert.equal(both.code, 64);
  assert.match(both.stderr, /each reads standard input/u);
  assert.deepEqual(writes(fleet.calls), []);
});

void test("moves a Session held by a registered Node to this machine", async () => {
  const fleet = world({ holder: "worker", turnText: finalText });
  const { code, stdout } = await move(fleet, [
    "--json",
    "session",
    "move",
    sourceId,
    "--to-node",
    "local",
    "--workspace",
    workspaceId,
    "--yes",
    "--command-id",
    "back-1",
  ]);
  assert.equal(code, 0);
  assert.deepEqual(envelope(stdout).result.result.target, {
    node: "local",
    sessionId: movedId,
  });
  assert.deepEqual(writes(fleet.calls), [
    "local session.create back-1",
    `worker session.archive ${sourceId} back-1.archive 7 Moved to local:${movedId}`,
    "local run back-1",
  ]);
  assert.ok(fleet.calls.includes(`local workspace.show ${workspaceId}`));
});

void test("takes the summary from --summary or standard input before the latest turn", async () => {
  const option = world({ turnText: finalText });
  await move(option, [...MOVE, "--summary", "Handover notes", "--yes"]);
  assert.equal(option.planned[0]?.text.endsWith("\n\nHandover notes"), true);
  assert.equal(option.calls.includes("local turn.show"), false);
  const piped = world();
  const { code } = await move(
    piped,
    [...MOVE, "--summary-stdin", "--yes"],
    "Notes from a pipe\n",
  );
  assert.equal(code, 0);
  assert.equal(piped.planned[0]?.text.endsWith("\n\nNotes from a pipe"), true);
});

/** A move the source refuses: exit 70, the move's own refusal code and no write on either Node. */
const assertRefusedBeforeAnyWrite = async (
  fleet: ReturnType<typeof world>,
  reason: RegExp,
) => {
  const { code, stderr } = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(code, 70);
  assert.equal(
    (JSON.parse(stderr) as { error: { code: string } }).error.code,
    "session_move_refused",
  );
  assert.match(stderr, reason);
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.calls.includes("worker plan"), false);
};

(["dispatching", "queued", "running"] as const).forEach((inFlight) => {
  void test(`refuses a Session whose latest turn is ${inFlight} before any write`, () =>
    assertRefusedBeforeAnyWrite(
      world({ inFlight, turnText: finalText }),
      /has a turn in flight or queued/u,
    ));
});

(["recovering", "starting", "stopping", "waiting-approval"] as const).forEach(
  (sourceState) => {
    void test(`refuses a Session that is ${sourceState} before any write`, () =>
      assertRefusedBeforeAnyWrite(
        world({ sourceState, turnText: finalText }),
        new RegExp(`is ${sourceState}; move it once it settles`, "u"),
      ));
  },
);

void test("stops with nothing written when the source Node is unreachable", async () => {
  const fleet = world({ turnText: finalText, unreachable: true });
  const { code, stderr } = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(code, 69);
  assert.equal(
    (JSON.parse(stderr) as { error: { code: string } }).error.code,
    "node_unavailable",
  );
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.created.size, 0);
  assert.equal(fleet.calls.includes("worker plan"), false);
  assert.equal(fleet.calls.includes("local turn.show"), false);
});

void test("refuses a source that already moved or ended before any write", async () => {
  const fleet = world({ archivedSource: true, turnText: finalText });
  const { code, stderr } = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(code, 70);
  assert.match(stderr, /is archived; it has already moved or ended/u);
  assert.deepEqual(writes(fleet.calls), []);
});

void test("refuses a move with no summary to carry before any write", async () => {
  const fleet = world();
  const { code, stderr } = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(code, 70);
  assert.match(stderr, /no final text to carry over/u);
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.calls.includes("worker plan"), false);
});

void test("asks for a flag where no person can confirm, and refuses a target it cannot name", async () => {
  const fleet = world({ turnText: finalText });
  const silent = await move(fleet, [...MOVE]);
  assert.equal(silent.code, 64);
  assert.match(silent.stderr, /--dry-run/u);
  const own = await move(fleet, [
    "session",
    "move",
    sourceId,
    "--to-node",
    "local",
    "--project",
    projectId,
    "--yes",
  ]);
  assert.equal(own.code, 64);
  const unscoped = await move(fleet, [
    "session",
    "move",
    sourceId,
    "--to-node",
    "worker",
    "--yes",
  ]);
  assert.equal(unscoped.code, 64);
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.calls.includes("worker plan"), false);
});
