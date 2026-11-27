import assert from "node:assert/strict";
import test from "node:test";

import type {
  Session,
  SessionRemoteChild,
  SessionSpawnRecordParameters,
} from "@maiaos/protocol";
import { Clock, type Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
  cancelRemoteChildren,
  type ChildNodeCalls,
  linkRemoteChild,
  type ParentNodeCalls,
  reconcileRemoteChildren,
} from "./effect.js";
import {
  type ChildSupervision,
  orphanRecordOf,
  type SupervisionAnswer,
} from "./session-supervision.js";

const at = "2026-11-26T10:00:00.000Z";

const silence = {
  error: {
    code: "node_unavailable",
    message: "Node worker did not answer.",
    retryable: true,
  },
  ok: false,
} as const;

const child = (state: Session["state"]): Session => ({
  createdAt: at,
  id: "session_child",
  parentSessionId: "session_parent",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state,
  updatedAt: at,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
});

/**
 * The parent's Node, which records each change a client sends, and the child's Node,
 * which a test drops or brings back. `asked` names each call to the child's
 * Node with the clock's milliseconds since the start.
 */
const world = () => {
  const records: Omit<SessionSpawnRecordParameters, "commandId">[] = [];
  const asked: string[] = [];
  const reach = { dropped: false };
  let remote: SessionRemoteChild | undefined;
  let held = child("running");
  const since = (call: string) =>
    Effect.map(Clock.currentTimeMillis, (now) => {
      asked.push(`${String(now)} ${call}`);
    });
  const parent: ParentNodeCalls<never> = {
    record: (parameters) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        records.push(parameters);
        const instant = new Date(now).toISOString();
        remote =
          parameters.outcome === "orphaned"
            ? {
                linkedAt: remote?.linkedAt ?? instant,
                node: parameters.node,
                orphanedAt: remote?.orphanedAt ?? instant,
                sessionId: parameters.childSessionId,
                state: "orphaned",
              }
            : {
                linkedAt: remote?.linkedAt ?? instant,
                node: parameters.node,
                sessionId: parameters.childSessionId,
                state: "linked",
                ...(parameters.state === undefined
                  ? {}
                  : { observedState: parameters.state }),
              };
        return {
          ok: true as const,
          value: {
            child: remote,
            delivery: "new" as const,
            method: "session.spawn.record" as const,
            parentSessionId: parameters.parentSessionId,
            receipt: {
              actorId: "actor_local_user",
              aggregateRevision: String(records.length),
              commandId: `command_${String(records.length)}`,
              createdAt: instant,
              eventCursor: String(records.length),
              method: "session.spawn.record",
              receiptId: `receipt_${String(records.length)}`,
              schemaVersion: 1 as const,
              state: "succeeded" as const,
              target: { id: parameters.childSessionId, type: "session-child" },
              updatedAt: instant,
            },
          },
        };
      }),
    showSession: () =>
      Effect.succeed({
        ok: true as const,
        value: {
          method: "session.show" as const,
          ...(remote === undefined ? {} : { remoteChildren: [remote] }),
          session: { ...child("stopped"), id: "session_parent" },
        },
      }),
  };
  const childNode: ChildNodeCalls<never> = {
    showSession: () =>
      Effect.as(
        since("show"),
        reach.dropped
          ? silence
          : {
              ok: true as const,
              value: { method: "session.show" as const, session: held },
            },
      ),
    stopSession: ({ expectedRevision }) =>
      Effect.map(since(`stop at ${expectedRevision}`), () => {
        if (reach.dropped) return silence;
        held = {
          ...held,
          revision: String(Number(held.revision) + 1),
          state: "stopped",
        };
        return {
          ok: true as const,
          value: {
            delivery: "new" as const,
            method: "session.stop" as const,
            receipt: {
              actorId: "actor_local_user",
              aggregateRevision: held.revision,
              commandId: "command_stop",
              createdAt: at,
              eventCursor: "1",
              method: "session.stop",
              receiptId: "receipt_stop",
              schemaVersion: 1 as const,
              state: "succeeded" as const,
              target: { id: held.id, type: "session" },
              updatedAt: at,
            },
            session: held,
          },
        };
      }),
  };
  return {
    asked,
    childNodes: (node: string) => (node === "worker" ? childNode : undefined),
    held: () => held,
    parent,
    reach,
    records,
  };
};

type World = ReturnType<typeof world>;

const link = (fleet: World) =>
  linkRemoteChild(fleet.parent, {
    childSessionId: "session_child",
    node: "worker",
    parentSessionId: "session_parent",
  });

/** Runs a supervision program under the test clock, moving it on by `advance`. */
const underClock = <TValue>(
  program: Effect.Effect<TValue>,
  advance: Duration.Input,
): Promise<TValue> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(program);
      yield* TestClock.adjust(advance);
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );

const outcomes = (
  answer: SupervisionAnswer<readonly ChildSupervision[]>,
): readonly ChildSupervision[] => {
  assert.equal(answer.ok, true);
  return answer.ok ? answer.value : [];
};

void test("a reachable child's Node stops it on the first attempt and nothing is orphaned", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet));
  const done = outcomes(
    await underClock(
      cancelRemoteChildren(fleet.parent, fleet.childNodes, "session_parent"),
      "0 millis",
    ),
  );
  assert.deepEqual(done, [
    {
      node: "worker",
      outcome: "stopped",
      sessionId: "session_child",
      state: "stopped",
    },
  ]);
  assert.deepEqual(fleet.asked, ["0 show", "0 stop at 1"]);
  assert.deepEqual(
    fleet.records.map(({ outcome }) => outcome),
    ["linked"],
  );
});

void test("a dropped child's Node is retried with backoff and the child is marked orphaned at the 12 s deadline, never stopped", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet));
  fleet.reach.dropped = true;
  const program = cancelRemoteChildren(
    fleet.parent,
    fleet.childNodes,
    "session_parent",
  );
  const done = outcomes(await underClock(program, "12 seconds"));
  // Backoff 250 ms doubling, at most 2 s apart, until the deadline.
  assert.deepEqual(fleet.asked, [
    "0 show",
    "250 show",
    "750 show",
    "1750 show",
    "3750 show",
    "5750 show",
    "7750 show",
    "9750 show",
    "11750 show",
  ]);
  assert.deepEqual(done, [
    {
      error: {
        code: "node_unavailable",
        message: "Node worker did not answer within 12 seconds.",
        retryable: true,
      },
      node: "worker",
      orphanedAt: "1970-01-01T00:00:12.000Z",
      outcome: "orphaned",
      sessionId: "session_child",
    },
  ]);
  assert.deepEqual(
    fleet.records.map(({ outcome, state }) => [outcome, state]),
    [
      ["linked", undefined],
      ["orphaned", undefined],
    ],
  );
  assert.equal(fleet.held().state, "running");
});

void test("an orphan stays orphaned while its Node is silent, then reconciliation applies the cancel once and clears the mark", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet));
  fleet.reach.dropped = true;
  await underClock(
    cancelRemoteChildren(fleet.parent, fleet.childNodes, "session_parent"),
    "12 seconds",
  );
  const silent = outcomes(
    await underClock(
      reconcileRemoteChildren(fleet.parent, fleet.childNodes, "session_parent"),
      "12 seconds",
    ),
  );
  assert.deepEqual(
    silent.map(({ outcome }) => outcome),
    ["unreachable"],
  );
  fleet.reach.dropped = false;
  fleet.asked.length = 0;
  const back = outcomes(
    await underClock(
      reconcileRemoteChildren(fleet.parent, fleet.childNodes, "session_parent"),
      "0 millis",
    ),
  );
  assert.deepEqual(back, [
    {
      node: "worker",
      outcome: "reconciled",
      sessionId: "session_child",
      state: "stopped",
    },
  ]);
  assert.deepEqual(fleet.asked, ["0 show", "0 stop at 1"]);
  assert.deepEqual(
    fleet.records.map(({ outcome, state }) => [outcome, state]),
    [
      ["linked", undefined],
      ["orphaned", undefined],
      ["reconciled", "stopped"],
    ],
  );
  const again = outcomes(
    await underClock(
      reconcileRemoteChildren(fleet.parent, fleet.childNodes, "session_parent"),
      "0 millis",
    ),
  );
  assert.deepEqual(again, []);
});

void test("a refusal from the child's Node is its answer: no retry, no orphan", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet));
  const refusing: ChildNodeCalls<never> = {
    showSession: () =>
      Effect.succeed({
        error: {
          code: "resource_not_found",
          message: "No such Session.",
          retryable: false,
        },
        ok: false,
      }),
    stopSession: () => Effect.die("A stop was not expected."),
  };
  const done = outcomes(
    await underClock(
      cancelRemoteChildren(fleet.parent, () => refusing, "session_parent"),
      "0 millis",
    ),
  );
  assert.deepEqual(
    done.map(({ error, outcome }) => [outcome, error?.code]),
    [["refused", "resource_not_found"]],
  );
  assert.deepEqual(
    fleet.records.map(({ outcome }) => outcome),
    ["linked"],
  );
});

void test("finds the orphan record of a child among the Nodes' answers for its parent", () => {
  const orphan = {
    linkedAt: at,
    node: "worker",
    orphanedAt: at,
    sessionId: "session_child",
    state: "orphaned",
  } as const;
  assert.deepEqual(
    orphanRecordOf([{}, { remoteChildren: [orphan] }], "session_child"),
    orphan,
  );
  assert.equal(
    orphanRecordOf(
      [
        {
          remoteChildren: [
            { ...orphan, orphanedAt: undefined, state: "linked" },
          ],
        },
      ],
      "session_child",
    ),
    undefined,
  );
});
