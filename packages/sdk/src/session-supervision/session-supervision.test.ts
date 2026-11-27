import assert from "node:assert/strict";
import test from "node:test";

import type {
  Session,
  SessionRemoteChild,
  SessionShowResult,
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
  requireReconciled,
  type ResumeCalls,
  type ResumeRequest,
  resumeSupervised,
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

/** What a client reports when it lost a mutation's reply: the mutation may have committed. */
const outcomeUnknown = {
  error: {
    code: "outcome_unknown",
    message: "Local request outcome unknown.",
    retryable: false,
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
  /** `lossy`: the next stop lands, then the Node goes silent before it replies. `unknown`: every stop answers that its outcome is unknown. */
  const reach = { dropped: false, lossy: false, unknown: false };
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
        if (reach.unknown) return outcomeUnknown;
        held = {
          ...held,
          revision: String(Number(held.revision) + 1),
          state: "stopped",
        };
        if (reach.lossy) {
          reach.dropped = true;
          return silence;
        }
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

const link = (fleet: World, node = "worker") =>
  linkRemoteChild(fleet.parent, {
    childSessionId: "session_child",
    node,
    parentSessionId: "session_parent",
  });

const cancel = (fleet: World, advance: Duration.Input) =>
  underClock(
    cancelRemoteChildren(fleet.parent, fleet.childNodes, "session_parent"),
    advance,
  );

const reconcile = (fleet: World, advance: Duration.Input) =>
  underClock(
    reconcileRemoteChildren(fleet.parent, fleet.childNodes, "session_parent"),
    advance,
  );

const recorded = (fleet: World) =>
  fleet.records.map(({ outcome, state }) => [outcome, state]);

const unregistered = {
  code: "node_unavailable",
  message: "Node elsewhere is not registered on this client.",
  retryable: true,
} as const;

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

void test("a child on a Node name this client has not registered is orphaned at once, never stopped", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet, "elsewhere"));
  const done = outcomes(await cancel(fleet, "0 millis"));
  assert.deepEqual(done, [
    {
      error: unregistered,
      node: "elsewhere",
      orphanedAt: "1970-01-01T00:00:00.000Z",
      outcome: "orphaned",
      sessionId: "session_child",
    },
  ]);
  assert.deepEqual(recorded(fleet), [
    ["linked", undefined],
    ["orphaned", undefined],
  ]);
  assert.deepEqual(fleet.asked, []);
});

void test("reconciling an orphan on a Node name this client has not registered keeps the mark", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet, "elsewhere"));
  await cancel(fleet, "0 millis");
  const done = outcomes(await reconcile(fleet, "0 millis"));
  assert.deepEqual(done, [
    {
      error: unregistered,
      node: "elsewhere",
      orphanedAt: "1970-01-01T00:00:00.000Z",
      outcome: "unreachable",
      sessionId: "session_child",
    },
  ]);
  assert.deepEqual(recorded(fleet), [
    ["linked", undefined],
    ["orphaned", undefined],
  ]);
});

void test("a child whose orphan mark the parent's Node refuses is unreachable with that refusal, never stopped", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet));
  fleet.reach.dropped = true;
  const refused = {
    code: "storage_conflict",
    message: "The parent Session was archived.",
    retryable: false,
  } as const;
  const parent: ParentNodeCalls<never> = {
    ...fleet.parent,
    record: (parameters) =>
      parameters.outcome === "orphaned"
        ? Effect.succeed({ error: refused, ok: false })
        : fleet.parent.record(parameters),
  };
  const done = outcomes(
    await underClock(
      cancelRemoteChildren(parent, fleet.childNodes, "session_parent"),
      "12 seconds",
    ),
  );
  assert.deepEqual(done, [
    {
      error: refused,
      node: "worker",
      outcome: "unreachable",
      sessionId: "session_child",
    },
  ]);
  assert.deepEqual(recorded(fleet), [["linked", undefined]]);
});

void test("an orphan whose reconciliation the parent's Node refuses is reported refused with that refusal, never reconciled", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet));
  fleet.reach.dropped = true;
  await cancel(fleet, "12 seconds");
  fleet.reach.dropped = false;
  const refused = {
    code: "storage_conflict",
    message: "The parent Session was archived.",
    retryable: false,
  } as const;
  const parent: ParentNodeCalls<never> = {
    ...fleet.parent,
    record: (parameters) =>
      parameters.outcome === "reconciled"
        ? Effect.succeed({ error: refused, ok: false })
        : fleet.parent.record(parameters),
  };
  const done = outcomes(
    await underClock(
      reconcileRemoteChildren(parent, fleet.childNodes, "session_parent"),
      "0 millis",
    ),
  );
  assert.deepEqual(done, [
    {
      error: refused,
      node: "worker",
      outcome: "refused",
      sessionId: "session_child",
      state: "stopped",
    },
  ]);
  assert.deepEqual(recorded(fleet), [
    ["linked", undefined],
    ["orphaned", undefined],
  ]);
});

void test("a stop whose outcome is unknown is no answer: retried until the deadline, then the child is orphaned, never refused", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet));
  fleet.reach.unknown = true;
  const done = outcomes(await cancel(fleet, "12 seconds"));
  assert.deepEqual(
    done.map(({ orphanedAt, outcome }) => [outcome, orphanedAt]),
    [["orphaned", "1970-01-01T00:00:12.000Z"]],
  );
  assert.ok(fleet.asked.filter((call) => call.includes("stop")).length > 1);
  assert.deepEqual(recorded(fleet), [
    ["linked", undefined],
    ["orphaned", undefined],
  ]);
});

void test("a cancel that landed before its Node went silent is reconciled once that Node answers, with no second stop", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet));
  fleet.reach.lossy = true;
  await cancel(fleet, "12 seconds");
  assert.equal(fleet.held().state, "stopped");
  fleet.reach.lossy = false;
  fleet.reach.dropped = false;
  fleet.asked.length = 0;
  const done = outcomes(await reconcile(fleet, "0 millis"));
  assert.deepEqual(
    done.map(({ outcome, state }) => [outcome, state]),
    [["reconciled", "stopped"]],
  );
  assert.deepEqual(fleet.asked, ["0 show"]);
  assert.equal(fleet.held().revision, "2");
});

const orphanAnswer = {
  remoteChildren: [
    {
      linkedAt: at,
      node: "worker",
      orphanedAt: at,
      sessionId: "session_child",
      state: "orphaned",
    },
  ],
} as const;

const { parentSessionId: _parent, ...topLevel } = child("stopped");

type ParentAnswer = SupervisionAnswer<
  Pick<SessionShowResult, "remoteChildren">
>;

/** What a Node that does not hold a Session answers to its show. */
const notHeld = {
  error: {
    code: "resource_not_found",
    message: "The session was not found.",
    retryable: false,
  },
  ok: false,
} as const;

void test("a resume of an ended orphan is refused until reconciliation; a live child or one with no parent needs no read", async () => {
  const reads: string[] = [];
  const parentShows = (shown: readonly object[]) => (parentId: string) => {
    reads.push(parentId);
    return Effect.succeed({
      ok: true as const,
      value: shown.map((value): ParentAnswer => ({ ok: true, value })),
    });
  };
  const refused = await Effect.runPromise(
    requireReconciled(parentShows([{}, orphanAnswer]), child("stopped")),
  );
  assert.deepEqual(refused, {
    error: {
      code: "session_child_orphaned",
      message: `Session session_child is orphaned on Node worker since ${at}: its parent's cancel got no answer. Reconcile its parent, session_parent, once that Node answers.`,
      retryable: false,
    },
    ok: false,
  });
  const cleared = await Effect.runPromise(
    requireReconciled(parentShows([{}]), child("failed")),
  );
  assert.deepEqual(cleared, { ok: true, value: undefined });
  assert.deepEqual(reads, ["session_parent", "session_parent"]);
  const unread = await Promise.all([
    Effect.runPromise(
      requireReconciled(parentShows([orphanAnswer]), child("running")),
    ),
    Effect.runPromise(requireReconciled(parentShows([orphanAnswer]), topLevel)),
  ]);
  assert.deepEqual(unread, [
    { ok: true, value: undefined },
    { ok: true, value: undefined },
  ]);
  assert.equal(reads.length, 2);
});

/** The gate's answer for a stopped child, given what each Node answered for its parent. */
const gate = (answers: readonly ParentAnswer[]) =>
  Effect.runPromise(
    requireReconciled(
      () => Effect.succeed({ ok: true as const, value: answers }),
      child("stopped"),
    ),
  );

void test("the reconciliation read fails closed: while no Node shows the parent and one gave no answer, the resume is refused with that Node's error", async () => {
  assert.deepEqual(await gate([notHeld, silence]), {
    error: {
      code: "node_unavailable",
      message:
        "Session session_child cannot resume before a Node that may hold its parent, session_parent, answers: Node worker did not answer.",
      retryable: true,
    },
    ok: false,
  });
  // A lost reply is no answer either.
  const lost = await gate([outcomeUnknown]);
  assert.equal(lost.ok, false);
  // The Node that holds the parent answered: another Node's silence hides no mark.
  assert.deepEqual(await gate([{ ok: true, value: {} }, silence]), {
    ok: true,
    value: undefined,
  });
  const marked = await gate([{ ok: true, value: orphanAnswer }, silence]);
  assert.equal(marked.ok, false);
  // Every Node answered and none holds the parent: no Node this client reaches can hold the mark.
  assert.deepEqual(await gate([notHeld, notHeld]), {
    ok: true,
    value: undefined,
  });
});

const claim = {
  children: { live: 2, total: 3 },
  sessionId: "session_parent",
} as const;

/** The Nodes a resume asks: the child's own, and each Node's answer for its parent. `sent` holds every resume the child's Node got. */
const resuming = (
  held: Session | undefined,
  parentAnswers: readonly ParentAnswer[] = [{ ok: true, value: {} }],
) => {
  const asked: string[] = [];
  const sent: ResumeRequest[] = [];
  const calls: ResumeCalls<never, string> = {
    claim: () => {
      asked.push("claim");
      return Effect.succeed({ ok: true, value: claim });
    },
    parentShows: (parentId) => {
      asked.push(`parent ${parentId}`);
      return Effect.succeed({ ok: true, value: parentAnswers });
    },
    resumeSession: (parameters) => {
      sent.push(parameters);
      return Effect.succeed({ ok: true, value: "resumed" });
    },
    showSession: () =>
      Effect.succeed(
        held === undefined
          ? notHeld
          : {
              ok: true as const,
              value: { method: "session.show" as const, session: held },
            },
      ),
  };
  return { asked, calls, sent };
};

const resume = { commandId: "command_resume", expectedRevision: "1" } as const;
/** A claim the caller wrote itself: more room than the parent has. */
const forged = { children: { live: 0, total: 0 }, sessionId: "session_parent" };
const askedToResume = {
  ...resume,
  parent: forged,
  sessionId: "session_child",
} as const;

void test("resumeSupervised refuses an ended orphan before any claim or resume, whatever claim the caller carried", async () => {
  const orphaned = resuming(child("stopped"), [
    { ok: true, value: orphanAnswer },
  ]);
  const refused = await Effect.runPromise(
    resumeSupervised(orphaned.calls, askedToResume),
  );
  assert.equal(refused.ok, false);
  assert.equal(
    refused.ok ? undefined : refused.error.code,
    "session_child_orphaned",
  );
  assert.deepEqual(orphaned.asked, ["parent session_parent"]);
  assert.deepEqual(orphaned.sent, []);
});

void test("resumeSupervised sends an ended child's resume with the claim it read, after the reconciliation read, never the caller's own", async () => {
  const ended = resuming(child("failed"));
  const done = await Effect.runPromise(
    resumeSupervised(ended.calls, askedToResume),
  );
  assert.deepEqual(done, { ok: true, value: "resumed" });
  assert.deepEqual(ended.asked, ["parent session_parent", "claim"]);
  assert.deepEqual(ended.sent, [
    { ...resume, parent: claim, sessionId: "session_child" },
  ]);
});

void test("resumeSupervised sends no claim for a live child, a Session with no parent or one its Node does not show, and reads no parent", async () => {
  const sessions = [child("recovering"), topLevel, undefined];
  const runs = sessions.map((held) => resuming(held));
  await Promise.all(
    runs.map(({ calls }) =>
      Effect.runPromise(resumeSupervised(calls, askedToResume)),
    ),
  );
  assert.deepEqual(
    runs.map(({ asked, sent }) => [asked, sent]),
    sessions.map(() => [[], [{ ...resume, sessionId: "session_child" }]]),
  );
});

void test("resumeSupervised sends nothing while a Node that may hold the parent gave no answer", async () => {
  const waiting = resuming(child("stopped"), [notHeld, silence]);
  const refused = await Effect.runPromise(
    resumeSupervised(waiting.calls, askedToResume),
  );
  assert.equal(refused.ok ? undefined : refused.error.code, "node_unavailable");
  assert.deepEqual(waiting.sent, []);
  assert.deepEqual(waiting.asked, ["parent session_parent"]);
});
