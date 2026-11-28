import assert from "node:assert/strict";
import test from "node:test";

import { EXECUTOR_IDS } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import { type CliIo, makeCli } from "../../index.js";
import { testEnvironment } from "../../testing/cli.js";
import { settle, stepTo } from "../../testing/scripted-node.js";
import {
  SUPERVISED_ORPHANED_AT,
  SUPERVISED_PARENT,
  SUPERVISED_WORKSPACE,
  supervisedFleet,
} from "../../testing/supervised-fleet.js";

type Fleet = ReturnType<typeof supervisedFleet>;

/** Output a test does not read. */
const ignore = (text: string): number => text.length;
type Ran = { code: number; stderr: string; stdout: string };

/** One CLI invocation under the test clock, which moves on to `until` milliseconds before the command must end. */
const run = (fleet: Fleet, argv: readonly string[], until = 0) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const stdout: string[] = [];
      const stderr: string[] = [];
      const io: CliIo = {
        stderr: (text) => stderr.push(text),
        stdout: (text) => stdout.push(text),
      };
      const fiber = yield* Effect.forkChild(
        makeCli(fleet.resolver)(argv, "0.0.0", io).pipe(
          Effect.provide(testEnvironment([])),
        ),
      );
      yield* settle;
      yield* stepTo(until);
      yield* settle;
      const code = yield* Fiber.join(fiber);
      return { code, stderr: stderr.join(""), stdout: stdout.join("") };
    }).pipe(Effect.provide(TestClock.layer())),
  );

const spawnChild = async (fleet: Fleet): Promise<string> => {
  const spawned = await run(fleet, [
    "--json",
    "session",
    "spawn",
    SUPERVISED_PARENT,
    "--harness",
    EXECUTOR_IDS.codex,
    "--workspace",
    SUPERVISED_WORKSPACE,
    "--to-node",
    "worker",
    "--yes",
  ]);
  assert.equal(spawned.code, 0, spawned.stderr);
  const parsed = JSON.parse(spawned.stdout) as {
    result: { result: { sessionId: string } };
  };
  return parsed.result.result.sessionId;
};

/** A stop that names the parent's Node: with a Node silent, routing the ID across every Node refuses. */
const STOP_CHILDREN = [
  "--json",
  "--node",
  "local",
  "session",
  "stop",
  SUPERVISED_PARENT,
  "--expected-revision",
  "3",
  "--children",
] as const;

type ChildLine = {
  readonly error?: { readonly code: string };
  readonly node: string;
  readonly orphanedAt?: string;
  readonly parentSessionId?: string;
  readonly sessionId?: string;
  readonly state?: string;
};

const childrenOf = ({ stdout }: Ran): readonly ChildLine[] =>
  (
    JSON.parse(stdout) as {
      result: { result: { children: readonly ChildLine[] } };
    }
  ).result.result.children;

const outcomes = (fleet: Fleet) =>
  fleet.records.map(({ outcome, state }) =>
    state === undefined
      ? String(outcome)
      : `${String(outcome)} ${String(state)}`,
  );

/** A stop the child's Node took as a cancel, by the worker's own count. */
const cancelsTaken = (fleet: Fleet) => fleet.stopsApplied();

void test("creates the child on the destination Node and links it to its parent on the parent's Node", async () => {
  const fleet = supervisedFleet();
  const child = await spawnChild(fleet);
  assert.deepEqual(fleet.records, [
    {
      childSessionId: child,
      commandId: fleet.records[0]?.commandId,
      node: "worker",
      outcome: "linked",
      parentSessionId: SUPERVISED_PARENT,
    },
  ]);
  const shown = await run(fleet, ["session", "show", SUPERVISED_PARENT]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(
    shown.stdout,
    new RegExp(`^child\\tworker\\t${child}\\tlinked$`, "mu"),
  );
});

void test("a cancel to a dropped destination is retried, and its child is orphaned at the 12 s deadline and never counted as cancelled", async () => {
  const fleet = supervisedFleet();
  const child = await spawnChild(fleet);
  fleet.reach.mode = "dropped";
  fleet.asked.length = 0;
  const stopped = await run(fleet, STOP_CHILDREN, 12_000);
  assert.notEqual(stopped.code, 0);
  // The client asks the worker again with backoff until the deadline, never after it.
  const times = fleet.asked.map((line) => Number(line.split(" ")[0]));
  assert.ok(times.length >= 8, fleet.asked.join(", "));
  assert.ok(
    times.every((ms) => ms < 12_000),
    fleet.asked.join(", "),
  );
  assert.deepEqual(outcomes(fleet), ["linked", "orphaned"]);
  const line = childrenOf(stopped).find(({ sessionId }) => sessionId === child);
  assert.deepEqual(line, {
    error: line?.error,
    node: "worker",
    orphanedAt: SUPERVISED_ORPHANED_AT,
    parentSessionId: SUPERVISED_PARENT,
    sessionId: child,
  });
  assert.equal(line?.error?.code, "node_unavailable");
  // 0 children assumed cancelled: no line says stopped, and the child still runs.
  assert.equal(
    childrenOf(stopped).filter(({ state }) => state === "stopped").length,
    0,
  );
  assert.equal(fleet.stateOf(child), "running");
  const shown = await run(fleet, [
    "--node",
    "local",
    "session",
    "show",
    SUPERVISED_PARENT,
  ]);
  assert.match(
    shown.stdout,
    new RegExp(
      `^child\\tworker\\t${child}\\torphaned since ${SUPERVISED_ORPHANED_AT}$`,
      "mu",
    ),
  );
});

void test("before the deadline the child is not yet orphaned", async () => {
  const fleet = supervisedFleet();
  await spawnChild(fleet);
  fleet.reach.mode = "dropped";
  const pending = Effect.runPromise(
    Effect.gen(function* () {
      const io: CliIo = { stderr: ignore, stdout: ignore };
      const fiber = yield* Effect.forkChild(
        makeCli(fleet.resolver)(STOP_CHILDREN, "0.0.0", io).pipe(
          Effect.provide(testEnvironment([])),
        ),
      );
      yield* settle;
      yield* stepTo(11_990);
      const early = outcomes(fleet);
      yield* stepTo(12_000);
      yield* settle;
      yield* Fiber.join(fiber);
      return early;
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.deepEqual(await pending, ["linked"]);
  assert.deepEqual(outcomes(fleet), ["linked", "orphaned"]);
});

void test("a reachable destination stops its child on the cancel, and nothing is orphaned", async () => {
  const fleet = supervisedFleet();
  const child = await spawnChild(fleet);
  const stopped = await run(fleet, STOP_CHILDREN);
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.deepEqual(outcomes(fleet), ["linked"]);
  assert.equal(fleet.stateOf(child), "stopped");
  assert.equal(cancelsTaken(fleet), 1);
  assert.deepEqual(
    childrenOf(stopped).filter(({ sessionId }) => sessionId === child),
    [
      {
        node: "worker",
        parentSessionId: SUPERVISED_PARENT,
        sessionId: child,
        state: "stopped",
      },
    ],
  );
});

void test("a grandchild whose Node is down is named, orphaned on its own parent's Node, and fails the command; reconciling the parent stops it once (D-389)", async () => {
  const fleet = supervisedFleet();
  const child = fleet.plant("local", SUPERVISED_PARENT);
  const grandchild = fleet.plant("worker", child);
  fleet.reach.mode = "dropped";
  const stopped = await run(fleet, STOP_CHILDREN, 12_000);
  // Unreachable and orphaned: the code a direct child's silence gets.
  assert.equal(stopped.code, 69, stopped.stderr);
  const lines = childrenOf(stopped);
  assert.deepEqual(
    lines.map(({ error, ...line }) => [line, error?.code]),
    [
      [{ node: "worker" }, "node_unavailable"],
      [
        {
          node: "local",
          parentSessionId: SUPERVISED_PARENT,
          sessionId: child,
          state: "stopped",
        },
        undefined,
      ],
      [
        {
          node: "worker",
          orphanedAt: SUPERVISED_ORPHANED_AT,
          parentSessionId: child,
          sessionId: grandchild,
        },
        "node_unavailable",
      ],
    ],
  );
  assert.equal(fleet.stateOf(grandchild), "running");
  assert.deepEqual(
    fleet.records.map(({ childSessionId, outcome, parentSessionId }) => [
      outcome,
      childSessionId,
      parentSessionId,
    ]),
    [["orphaned", grandchild, child]],
  );
  fleet.reach.mode = "up";
  const reconciled = await run(fleet, [
    "--json",
    "session",
    "reconcile",
    SUPERVISED_PARENT,
  ]);
  assert.equal(reconciled.code, 0, reconciled.stderr);
  assert.deepEqual(outcomes(fleet), ["orphaned", "reconciled stopped"]);
  assert.equal(fleet.stateOf(grandchild), "stopped");
  assert.equal(cancelsTaken(fleet), 1);
});

void test("an orphan whose cancel landed without a reply takes no resume until reconciliation, which applies exactly one cancel and clears the mark", async () => {
  const fleet = supervisedFleet();
  const child = await spawnChild(fleet);
  fleet.reach.mode = "lossy";
  await run(fleet, STOP_CHILDREN, 12_000);
  assert.deepEqual(outcomes(fleet), ["linked", "orphaned"]);
  assert.equal(cancelsTaken(fleet), 1);
  fleet.reach.mode = "up";
  const resume = await run(fleet, [
    "--json",
    "--node",
    "worker",
    "session",
    "resume",
    child,
    "--expected-revision",
    "2",
  ]);
  assert.notEqual(resume.code, 0);
  assert.match(resume.stderr, /session_child_orphaned/u);
  assert.deepEqual(fleet.resumes, []);
  const reconciled = await run(fleet, [
    "--json",
    "session",
    "reconcile",
    SUPERVISED_PARENT,
  ]);
  assert.equal(reconciled.code, 0, reconciled.stderr);
  assert.deepEqual(outcomes(fleet), [
    "linked",
    "orphaned",
    "reconciled stopped",
  ]);
  assert.equal(cancelsTaken(fleet), 1);
  assert.equal(fleet.remote.get(child)?.state, "linked");
  const again = await run(fleet, [
    "--json",
    "--node",
    "worker",
    "session",
    "resume",
    child,
    "--expected-revision",
    "2",
  ]);
  assert.equal(again.code, 0, again.stderr);
  assert.deepEqual(fleet.resumes, [`worker ${child}`]);
});

void test("an orphan whose cancel never landed stays orphaned while its Node is silent, then reconciliation stops it once", async () => {
  const fleet = supervisedFleet();
  const child = await spawnChild(fleet);
  fleet.reach.mode = "dropped";
  await run(fleet, STOP_CHILDREN, 12_000);
  const silent = await run(
    fleet,
    ["--json", "--node", "local", "session", "reconcile", SUPERVISED_PARENT],
    12_000,
  );
  assert.notEqual(silent.code, 0);
  assert.equal(fleet.remote.get(child)?.state, "orphaned");
  assert.equal(cancelsTaken(fleet), 0);
  fleet.reach.mode = "up";
  const reconciled = await run(fleet, [
    "--json",
    "session",
    "reconcile",
    SUPERVISED_PARENT,
  ]);
  assert.equal(reconciled.code, 0, reconciled.stderr);
  assert.equal(fleet.stateOf(child), "stopped");
  assert.equal(cancelsTaken(fleet), 1);
  assert.deepEqual(outcomes(fleet), [
    "linked",
    "orphaned",
    "reconciled stopped",
  ]);
  const idle = await run(fleet, ["session", "reconcile", SUPERVISED_PARENT]);
  assert.equal(idle.code, 0, idle.stderr);
  assert.match(idle.stdout, /^No orphaned child of /mu);
  assert.equal(cancelsTaken(fleet), 1);
});
