import assert from "node:assert/strict";
import test from "node:test";

import { makeCli } from "../../index.js";

import {
  finalText,
  movedId,
  projectId,
  sourceId,
  workspaceId,
} from "./testing/records.js";
import { envelope, execute, killed, writes } from "./testing/runs.js";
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

void test("a retry with the same --command-id reuses the new Session and finishes the archive", async () => {
  const fleet = world({ archive: "unavailable", turnText: finalText });
  const retryable = ["--json", ...MOVE, "--yes", "--command-id", "move-1"];
  const first = await move(fleet, retryable);
  assert.equal(first.code, 69);
  const stopped = envelope(first.stdout);
  assert.equal(stopped.ok, false);
  assert.deepEqual(stopped.result.result.target, {
    node: "worker",
    sessionId: movedId,
  });
  assert.equal(stopped.result.result.archived, false);
  const second = await move(fleet, retryable);
  assert.equal(second.code, 0);
  assert.equal(envelope(second.stdout).result.result.archived, true);
  assert.equal(fleet.created.size, 1);
  const archiveCall = `local session.archive ${sourceId} move-1.archive 7 Moved to worker:${movedId}`;
  assert.deepEqual(writes(fleet.calls), [
    "worker session.create move-1",
    archiveCall,
    "worker session.create move-1",
    archiveCall,
    "worker run move-1",
  ]);
});

void test("a retry after the archive committed asks its receipt instead of archiving again", async () => {
  const fleet = world({ turnText: finalText });
  fleet.archived.add("move-2.archive");
  const { code, stdout } = await move(fleet, [
    "--json",
    ...MOVE,
    "--yes",
    "--command-id",
    "move-2",
  ]);
  assert.equal(code, 0);
  assert.equal(envelope(stdout).result.result.archived, true);
  assert.deepEqual(writes(fleet.calls), [
    "worker session.create move-2",
    "worker run move-2",
  ]);
});

void test("a retry after an unknown archive that committed finishes the move of a coding Session", async () => {
  const fleet = world({
    archive: "unknown",
    coding: true,
    committed: true,
    turnText: finalText,
  });
  const retryable = ["--json", ...MOVE, "--yes", "--command-id", "move-5"];
  const first = await move(fleet, retryable);
  assert.equal(first.code, 76);
  assert.equal(envelope(first.stdout).result.result.archived, false);
  const second = await move(fleet, retryable);
  assert.equal(second.code, 0);
  const { result } = envelope(second.stdout).result;
  assert.equal(result.archived, true);
  assert.deepEqual(result.target, { node: "worker", sessionId: movedId });
  assert.equal(fleet.created.size, 1);
  const archives = writes(fleet.calls).filter((call) =>
    call.includes("session.archive"),
  );
  assert.equal(archives.length, 1);
  assert.ok(fleet.calls.includes("local receipt.get move-5.archive"));
});

void test("a retry that pins the revision it archived still finishes", async () => {
  const fleet = world({
    archive: "unknown",
    coding: true,
    committed: true,
    turnText: finalText,
  });
  const retryable = [
    "--json",
    ...MOVE,
    "--yes",
    "--expected-revision",
    "7",
    "--command-id",
    "move-8",
  ];
  const first = await move(fleet, retryable);
  assert.equal(first.code, 76);
  const second = await move(fleet, retryable);
  assert.equal(second.code, 0);
  assert.equal(envelope(second.stdout).result.result.archived, true);
  assert.equal(fleet.created.size, 1);
});

void test("a retry under another command ID still refuses a coding Session that already moved", async () => {
  const fleet = world({ coding: true, turnText: finalText });
  const done = await move(fleet, [...MOVE, "--yes", "--command-id", "move-6"]);
  assert.equal(done.code, 0);
  const again = await move(fleet, [
    "--json",
    ...MOVE,
    "--yes",
    "--command-id",
    "move-7",
  ]);
  assert.equal(again.code, 70);
  assert.match(again.stderr, /is archived; it has already moved or ended/u);
  assert.equal(fleet.created.size, 1);
});

void test("reports an archive whose outcome is unknown with the command to reconcile", async () => {
  const fleet = world({ archive: "unknown", turnText: finalText });
  const { code, stdout } = await move(fleet, [
    "--json",
    ...MOVE,
    "--yes",
    "--command-id",
    "move-3",
  ]);
  assert.equal(code, 76);
  const { error, result } = envelope(stdout);
  assert.equal(error?.code, "outcome_unknown");
  assert.deepEqual(result.result.recovery, { commandId: "move-3.archive" });
  assert.equal(result.result.archived, false);
});

void test("says in words where the new Session is and how to finish", async () => {
  const fleet = world({ archive: "unavailable", turnText: finalText });
  const { stdout } = await move(fleet, [...MOVE, "--yes"]);
  assert.match(stdout, new RegExp(`Created ${movedId} on worker`, "u"));
  assert.match(stdout, /Run the same command again to finish/u);
  const named = world({ archive: "unavailable", turnText: finalText });
  const again = await move(named, [...MOVE, "--yes", "--command-id", "move-4"]);
  assert.match(again.stdout, /Run the same command again to finish/u);
  const done = await move(world({ turnText: finalText }), [...MOVE, "--yes"]);
  assert.match(
    done.stdout,
    /Moved .* to .* on worker; the source is archived/u,
  );
});

/** The one `session.create` key a fleet saw, which every step of a move derives its own from. */
const createKey = (calls: readonly string[]) => [
  ...new Set(
    calls.flatMap((call) => {
      const key = /^worker session\.create (\S+)$/u.exec(call)?.[1];
      return key === undefined ? [] : [key];
    }),
  ),
];

const archivesOf = (calls: readonly string[]) =>
  calls.filter((call) => call.includes(" session.archive "));

/** What a move may start or send on the target: nothing before the source's archive commits. */
const startsOf = (calls: readonly string[]) =>
  calls.filter((call) => / (?:run|session\.start|turn\.send) /u.test(call));

void test("a failure between the new Session's creation and the source's archive leaves the source intact and the Session running once", async () => {
  const fleet = world({
    coding: true,
    kill: "before-archive",
    turnText: finalText,
  });
  const command = [...MOVE, "--yes"];
  await killed(fleet, command);
  assert.equal(fleet.archived.size, 0);
  assert.deepEqual([...fleet.live], [`local ${sourceId}`]);
  assert.deepEqual(startsOf(fleet.calls), []);
  const [key, ...others] = createKey(fleet.calls);
  assert.ok(key);
  assert.deepEqual(others, []);
  const archive = `local session.archive ${sourceId} ${key}.archive 7 Moved to worker:${movedId}`;
  assert.deepEqual(writes(fleet.calls), [
    `worker session.create ${key}`,
    archive,
  ]);
  const retry = await move(fleet, ["--json", ...command]);
  assert.equal(retry.code, 0, retry.stderr);
  assert.equal(envelope(retry.stdout).result.result.archived, true);
  assert.deepEqual(writes(fleet.calls), [
    `worker session.create ${key}`,
    archive,
    `worker session.create ${key}`,
    archive,
    `worker run ${key}`,
  ]);
  assert.equal(fleet.created.size, 1);
  assert.deepEqual([...fleet.live], [`worker ${movedId}`]);
  assert.equal(fleet.peak(), 1);
});

void test("a move killed right after the source's archive committed finishes on a plain retry, archiving once", async () => {
  const fleet = world({
    coding: true,
    kill: "after-archive",
    turnText: finalText,
  });
  const command = [...MOVE, "--yes"];
  await killed(fleet, command);
  assert.deepEqual([...fleet.live], []);
  assert.deepEqual(startsOf(fleet.calls), []);
  assert.equal(fleet.created.size, 1);
  const retry = await move(fleet, ["--json", ...command]);
  assert.equal(retry.code, 0, retry.stderr);
  const { result } = envelope(retry.stdout).result;
  assert.equal(result.archived, true);
  assert.deepEqual(result.target, { node: "worker", sessionId: movedId });
  assert.equal(archivesOf(fleet.calls).length, 1);
  assert.equal(fleet.created.size, 1);
  assert.deepEqual([...fleet.live], [`worker ${movedId}`]);
  assert.equal(fleet.peak(), 1);
});

void test("--no-start: a move killed before the archive finishes on a plain retry with one note and one Session", async () => {
  const fleet = world({ kill: "before-archive", turnText: finalText });
  const command = [...MOVE, "--no-start", "--yes"];
  await killed(fleet, command);
  assert.deepEqual([...fleet.live], [`local ${sourceId}`]);
  const retry = await move(fleet, ["--json", ...command]);
  assert.equal(retry.code, 0, retry.stderr);
  assert.equal(envelope(retry.stdout).result.result.archived, true);
  assert.equal(fleet.notes.size, 1);
  assert.equal(fleet.created.size, 1);
  assert.deepEqual([...fleet.live], []);
  assert.equal(fleet.peak(), 1);
});

void test("a start that fails after the archive leaves the new Session waiting, and the same command starts it", async () => {
  const fleet = world({ coding: true, startFails: true, turnText: finalText });
  const command = ["--json", ...MOVE, "--yes"];
  const first = await move(fleet, command);
  assert.notEqual(first.code, 0);
  const stopped = envelope(first.stdout);
  assert.equal(stopped.ok, false);
  assert.equal(stopped.result.result.archived, true);
  assert.deepEqual(stopped.result.result.target, {
    node: "worker",
    sessionId: movedId,
  });
  assert.deepEqual([...fleet.live], []);
  const second = await move(fleet, command);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(archivesOf(fleet.calls).length, 1);
  assert.equal(fleet.created.size, 1);
  assert.deepEqual([...fleet.live], [`worker ${movedId}`]);
  assert.equal(fleet.peak(), 1);
  const words = await move(
    world({ coding: true, startFails: true, turnText: finalText }),
    [...MOVE, "--yes"],
  );
  assert.match(
    words.stdout,
    new RegExp(
      `Created ${movedId} on worker and archived the source ${sourceId}, but the new Session did not start: .* Run the same command again to finish`,
      "u",
    ),
  );
});

void test("a create that fails but names the new Session stops before the archive, leaves the source as it was and reports the error", async () => {
  const fleet = world({
    coding: true,
    createFails: true,
    turnText: finalText,
  });
  const first = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.notEqual(first.code, 0);
  const stopped = envelope(first.stdout);
  assert.equal(stopped.ok, false);
  assert.equal(stopped.error?.code, "session_failed");
  assert.equal(stopped.result.result.archived, false);
  assert.deepEqual(stopped.result.result.target, {
    node: "worker",
    sessionId: movedId,
  });
  assert.deepEqual(archivesOf(fleet.calls), []);
  assert.deepEqual(startsOf(fleet.calls), []);
  assert.equal(fleet.archived.size, 0);
  assert.deepEqual([...fleet.live], [`local ${sourceId}`]);
  const words = await move(
    world({ coding: true, createFails: true, turnText: finalText }),
    [...MOVE, "--yes"],
  );
  assert.match(
    words.stdout,
    new RegExp(
      `Created ${movedId} on worker, but the source ${sourceId} is not archived: .* Run the same command again to finish`,
      "u",
    ),
  );
});

void test("a plain retry of a finished move creates nothing new and archives nothing again", async () => {
  const fleet = world({ coding: true, turnText: finalText });
  const command = ["--json", ...MOVE, "--yes"];
  const first = await move(fleet, command);
  assert.equal(first.code, 0);
  const second = await move(fleet, command);
  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(
    envelope(second.stdout).result.result.target,
    envelope(first.stdout).result.result.target,
  );
  assert.equal(fleet.created.size, 1);
  assert.equal(archivesOf(fleet.calls).length, 1);
  assert.deepEqual([...fleet.live], [`worker ${movedId}`]);
  assert.equal(fleet.peak(), 1);
});

void test("a move's own command ID derives from what it moves, so a plain retry finds its Session and another move gets its own", async () => {
  const keyOf = async (extra: readonly string[]) => {
    const fleet = world({ turnText: finalText });
    await move(fleet, [...MOVE, ...extra, "--yes"]);
    const keys = createKey(fleet.calls);
    assert.equal(keys.length, 1);
    return keys[0] ?? "";
  };
  const plain = await keyOf([]);
  assert.match(plain, /^move-[0-9a-f]{32}$/u);
  assert.equal(await keyOf([]), plain);
  assert.notEqual(await keyOf(["--no-start"]), plain);
  const fleet = world({ turnText: finalText });
  await move(fleet, [
    "session",
    "move",
    sourceId,
    "--to-node",
    "worker",
    "--workspace",
    workspaceId,
    "--yes",
  ]);
  assert.notEqual(createKey(fleet.calls)[0], plain);
});
