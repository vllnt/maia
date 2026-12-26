import assert from "node:assert/strict";
import test from "node:test";

import { makeCli } from "../../index.js";

import {
  finalText,
  header,
  movedId,
  noteId,
  projectId,
  sourceId,
  STARTED_REVISION,
  workspaceId,
} from "./testing/records.js";
import {
  argv,
  envelope,
  execute,
  movedLabels,
  writes,
} from "./testing/runs.js";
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

void test("--no-start stores the seed as one context note and starts nothing", async () => {
  const fleet = world({ turnText: finalText });
  const { code, stdout } = await move(fleet, [
    "--json",
    ...MOVE,
    "--no-start",
    "--yes",
    "--command-id",
    "seed-0",
  ]);
  assert.equal(code, 0);
  const { result } = envelope(stdout);
  assert.equal(result.result.started, false);
  assert.equal(result.result.seedNoteId, noteId);
  assert.equal(result.result.archived, true);
  assert.deepEqual(writes(fleet.calls), [
    "worker note.record seed-0.seed",
    "worker session.create seed-0",
    `local session.archive ${sourceId} seed-0.archive 7 Moved to worker:${movedId}`,
  ]);
  assert.equal(
    fleet.calls.some((call) =>
      / (?:run|session\.start|turn\.send) /u.test(call),
    ),
    false,
  );
  assert.equal(fleet.notes.get("seed-0.seed")?.body, `${header}${finalText}`);
  assert.deepEqual(fleet.recorded, [{ projectId }]);
  const [input] = fleet.creates;
  assert.deepEqual(
    input?.labels,
    Object.fromEntries([
      ...Object.entries(movedLabels),
      ["moved-seed-note", noteId],
    ]),
  );
  assert.equal(input?.executor, "codex-cli");
  assert.equal(input?.workspaceId, workspaceId);
});

void test("--no-start with --workspace records the note on that Workspace's Project", async () => {
  const fleet = world({ turnText: finalText });
  const { code } = await move(fleet, [
    "session",
    "move",
    sourceId,
    "--to-node",
    "worker",
    "--workspace",
    workspaceId,
    "--no-start",
    "--yes",
  ]);
  assert.equal(code, 0);
  assert.deepEqual(fleet.recorded, [{ projectId }]);
  assert.equal(fleet.creates[0]?.workspaceId, workspaceId);
  assert.ok(fleet.calls.includes(`worker workspace.show ${workspaceId}`));
});

void test("--no-start: a retry with the same --command-id adds no second note or Session", async () => {
  const fleet = world({ archive: "unavailable", turnText: finalText });
  const retryable = [
    "--json",
    ...MOVE,
    "--no-start",
    "--yes",
    "--command-id",
    "seed-1",
  ];
  const first = await move(fleet, retryable);
  assert.equal(first.code, 69);
  const stopped = envelope(first.stdout).result.result;
  assert.equal(stopped.seedNoteId, noteId);
  assert.equal(stopped.archived, false);
  assert.equal(stopped.next, undefined);
  const second = await move(fleet, retryable);
  assert.equal(second.code, 0);
  assert.equal(fleet.notes.size, 1);
  assert.equal(fleet.created.size, 1);
  const archive = `local session.archive ${sourceId} seed-1.archive 7 Moved to worker:${movedId}`;
  assert.deepEqual(writes(fleet.calls), [
    "worker note.record seed-1.seed",
    "worker session.create seed-1",
    archive,
    "worker note.record seed-1.seed",
    "worker session.create seed-1",
    archive,
  ]);
});

void test("--no-start prints commands that run against the real command tree and send the seed", async () => {
  const fleet = world({ turnText: finalText });
  const { stdout } = await move(fleet, [
    "--json",
    ...MOVE,
    "--no-start",
    "--yes",
  ]);
  const { next } = envelope(stdout).result.result as { next: string[] };
  const [start, deliver] = next;
  assert.ok(start && deliver);
  const started = await move(fleet, argv(start));
  assert.equal(started.code, 0);
  assert.ok(fleet.calls.includes(`worker session.start ${movedId} 1`));
  const [show, extract, send] = deliver.split(" | ");
  assert.ok(show && send);
  assert.equal(extract, "jq -r .result.result.note.body");
  const shown = await move(fleet, argv(show));
  assert.equal(shown.code, 0);
  const { body } = envelope(shown.stdout).result.result.note as {
    body: string;
  };
  const sent = await move(fleet, argv(send), `${body}\n`);
  assert.equal(sent.code, 0);
  assert.ok(
    fleet.calls.includes(`worker turn.send ${movedId} ${STARTED_REVISION}`),
  );
  assert.deepEqual(
    fleet.prompts.map((prompt) => prompt.trimEnd()),
    [`${header}${finalText}`],
  );
});

void test("--no-start says in words where the seed is and how to send it", async () => {
  const fleet = world({ turnText: finalText });
  const { stdout } = await move(fleet, [...MOVE, "--no-start", "--yes"]);
  assert.match(stdout, /without a first turn; the source is archived/u);
  assert.match(stdout, new RegExp(`seed note: ${noteId}`, "u"));
  assert.match(stdout, /maia --node worker session start /u);
  assert.match(stdout, /session turn send --session .* --prompt-stdin/u);
});

void test("--no-start refuses a seed longer than a context note holds, before any write", async () => {
  const limit = 4096;
  const fits = "x".repeat(limit - header.length);
  const edge = world();
  const ok = await move(edge, [
    ...MOVE,
    "--no-start",
    "--yes",
    "--summary",
    fits,
  ]);
  assert.equal(ok.code, 0);
  assert.equal(edge.notes.size, 1);
  const fleet = world();
  const { code, stderr } = await move(fleet, [
    ...MOVE,
    "--no-start",
    "--yes",
    "--summary",
    `${fits}x`,
  ]);
  assert.equal(code, 70);
  assert.match(stderr, /holds 4096/u);
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.notes.size, 0);
  const started = await move(world(), [
    ...MOVE,
    "--yes",
    "--summary",
    `${fits}x`,
  ]);
  assert.equal(started.code, 0);
});

void test("declares a summary move as the summary alone, with no native history and no code", async () => {
  const carries =
    /carries:\s+the summary only; no native history and no code moves with it/u;
  const fleet = world({ turnText: finalText });
  const preview = await move(fleet, [...MOVE, "--dry-run"]);
  assert.match(preview.stdout, carries);
  const moved = await move(fleet, [...MOVE, "--yes"]);
  assert.match(moved.stdout, carries);
  const seeded = await move(world({ turnText: finalText }), [
    ...MOVE,
    "--no-start",
    "--yes",
  ]);
  assert.match(seeded.stdout, carries);
  const json = await move(world({ turnText: finalText }), [
    "--json",
    ...MOVE,
    "--yes",
  ]);
  assert.equal(envelope(json.stdout).result.result.carries, "summary");
});

void test("declares where a coding Session's branch stays, and deletes nothing", async () => {
  const fleet = world({ coding: true, dirty: true, turnText: finalText });
  const preview = await move(fleet, ["--json", ...MOVE, "--dry-run"]);
  const previewed = envelope(preview.stdout).result.result;
  assert.deepEqual(previewed.worktree, {
    branch: "maia/session_01",
    node: "local",
  });
  assert.match(
    (previewed.steps as string[]).join("\n"),
    /commits any uncommitted work to branch maia\/session_01 on local\. The branch stays there, is not copied to worker and is never deleted/u,
  );
  const text = await move(fleet, [...MOVE, "--dry-run"]);
  assert.match(
    text.stdout,
    /branch:\s+maia\/session_01 stays on local, not copied/u,
  );
  assert.deepEqual(writes(fleet.calls), []);
  const applied = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.deepEqual(envelope(applied.stdout).result.result.worktree, {
    branch: "maia/session_01",
    branchRevision: "c".repeat(40),
    node: "local",
    snapshot: "committed",
  });
  const dirty = await move(
    world({ coding: true, dirty: true, turnText: finalText }),
    [...MOVE, "--yes"],
  );
  assert.match(
    dirty.stdout,
    /branch:\s+maia\/session_01 stays on local, uncommitted work committed to it/u,
  );
  const clean = await move(world({ coding: true, turnText: finalText }), [
    ...MOVE,
    "--yes",
  ]);
  assert.match(clean.stdout, /branch:\s+maia\/session_01 stays on local\n/u);
  assert.doesNotMatch(clean.stdout, /committed to it/u);
  assert.equal(
    fleet.calls.some((call) => /delete|prune|remove/u.test(call)),
    false,
  );
});

/** The calls a paired Node refused, as `<node> role_denied <method>`. */
const deniedCalls = (calls: readonly string[]) =>
  calls.filter((call) => call.includes(" role_denied "));

void test("moves a Session onto a paired Node and back with paired operations alone", async () => {
  const onto = world({ paired: { worker: "operator" }, turnText: finalText });
  const there = await move(onto, [
    "--json",
    ...MOVE,
    "--yes",
    "--command-id",
    "pair-1",
  ]);
  assert.equal(there.code, 0, there.stderr);
  assert.deepEqual(deniedCalls(onto.calls), []);
  assert.deepEqual(writes(onto.calls), [
    "worker session.create pair-1",
    `local session.archive ${sourceId} pair-1.archive 7 Moved to worker:${movedId}`,
    "worker run pair-1",
  ]);

  const back = world({
    holder: "worker",
    paired: { worker: "operator" },
    turnText: finalText,
  });
  const here = await move(back, [
    "--json",
    "--node",
    "worker",
    "session",
    "move",
    sourceId,
    "--to-node",
    "local",
    "--workspace",
    workspaceId,
    "--yes",
    "--command-id",
    "pair-2",
  ]);
  assert.equal(here.code, 0, here.stderr);
  assert.deepEqual(deniedCalls(back.calls), []);
  assert.deepEqual(writes(back.calls), [
    "local session.create pair-2",
    `worker session.archive ${sourceId} pair-2.archive 7 Moved to local:${movedId}`,
    "local run pair-2",
  ]);
});

void test("--no-start toward a paired Node is refused at the preview, before any write, and names the default move", async () => {
  const refusals = ["--dry-run", "--yes"].map(async (mode) => {
    const fleet = world({
      paired: { worker: "operator" },
      turnText: finalText,
    });
    const { code, stderr } = await move(fleet, [
      "--json",
      ...MOVE,
      "--no-start",
      mode,
    ]);
    assert.notEqual(code, 0);
    const { error } = JSON.parse(stderr) as {
      error: { code: string; message: string };
    };
    assert.equal(error.code, "session_move_refused");
    assert.match(error.message, /Node worker is paired/u);
    assert.match(error.message, /without '--no-start'/u);
    assert.deepEqual(writes(fleet.calls), []);
    assert.deepEqual(deniedCalls(fleet.calls), []);
    assert.equal(
      fleet.calls.some((call) => / (?:plan|turn\.show)$/u.test(call)),
      false,
    );
  });
  await Promise.all(refusals);
  const fromPaired = world({
    holder: "worker",
    paired: { worker: "operator" },
    turnText: finalText,
  });
  const { code, stderr } = await move(fromPaired, [
    "--json",
    "--node",
    "worker",
    "session",
    "move",
    sourceId,
    "--to-node",
    "local",
    "--project",
    projectId,
    "--no-start",
    "--yes",
  ]);
  assert.equal(code, 0, stderr);
  assert.deepEqual(deniedCalls(fromPaired.calls), []);
  assert.equal(fromPaired.notes.size, 1);
});

void test("a stop that wrote nothing never says to run the command again to finish", async () => {
  const fleet = world({ paired: { worker: "reader" }, turnText: finalText });
  const { code, stderr, stdout } = await move(fleet, [...MOVE, "--yes"]);
  assert.notEqual(code, 0);
  assert.deepEqual(deniedCalls(fleet.calls), [
    "worker role_denied session.create",
  ]);
  assert.deepEqual(writes(fleet.calls), []);
  const printed = `${stdout}${stderr}`;
  assert.match(
    printed,
    /No Session was created on worker; the source is unchanged/u,
  );
  assert.doesNotMatch(printed, /Run the same command again/u);
});
