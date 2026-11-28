import assert from "node:assert/strict";
import test from "node:test";

import {
  localNodeRequestPayloadSchema,
  type ProtocolError,
  type Session,
  type SessionRemoteChild,
  type SessionShowResult,
  type SessionSpawnRecordParameters,
  type SessionSpawnRecordResult,
  type SessionStopResult,
} from "@maiaos/protocol";
import { Clock, type Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
  createLocalNodeClient,
  type LocalNodeClient,
} from "../client/index.js";
import { createMaiaClient } from "../request/index.js";

import {
  cancelSubtree,
  type ChildNodeCalls,
  linkRemoteChild,
  type ParentNodeCalls,
  reconcileSubtree,
  requireReconciled,
  type ResumeCalls,
  resumeSupervised,
  type SupervisedFleet,
  type SupervisedNodeCalls,
  type SupervisedResume,
} from "./effect.js";
import {
  type ChildSupervision,
  type DescendantSupervision,
  orphanRecordOf,
  type SessionResumeRequest,
  type SupervisedResumeClaim,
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

/** The parent every walk in this file starts from, on the Node that holds it. */
const ROOT = { node: "local", sessionId: "session_parent" } as const;

/** What a Node answers to a stop that landed. */
const stopResult = (session: Session): SessionStopResult => ({
  delivery: "new",
  method: "session.stop",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: session.revision,
    commandId: "command_stop",
    createdAt: at,
    eventCursor: "1",
    method: "session.stop",
    receiptId: "receipt_stop",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: session.id, type: "session" },
    updatedAt: at,
  },
  session,
});

/** What a parent's Node answers to its `count`th record. */
const recordResult = (
  parameters: Omit<SessionSpawnRecordParameters, "commandId">,
  remote: SessionRemoteChild,
  count: number,
): SessionSpawnRecordResult => ({
  child: remote,
  delivery: "new",
  method: "session.spawn.record",
  parentSessionId: parameters.parentSessionId,
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: String(count),
    commandId: `command_${String(count)}`,
    createdAt: remote.linkedAt,
    eventCursor: String(count),
    method: "session.spawn.record",
    receiptId: `receipt_${String(count)}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: parameters.childSessionId, type: "session-child" },
    updatedAt: remote.linkedAt,
  },
});

/** The link a parent's Node holds after a record, given the one it held. */
const linkAfter = (
  parameters: Omit<SessionSpawnRecordParameters, "commandId">,
  before: SessionRemoteChild | undefined,
  instant: string,
): SessionRemoteChild => ({
  linkedAt: before?.linkedAt ?? instant,
  node: parameters.node,
  sessionId: parameters.childSessionId,
  ...(parameters.outcome === "orphaned"
    ? { orphanedAt: before?.orphanedAt ?? instant, state: "orphaned" }
    : {
        state: "linked",
        ...(parameters.state === undefined
          ? {}
          : { observedState: parameters.state }),
      }),
});

/**
 * The parent's Node, which records each change a client sends, and the child's Node,
 * which a test drops or brings back. `asked` names each call to the child's
 * Node with the clock's milliseconds since the start.
 */
const world = () => {
  const records: Omit<SessionSpawnRecordParameters, "commandId">[] = [];
  const asked: string[] = [];
  /** `lossy`: the next stop lands, then the Node goes silent before it replies. `unknown`: every stop answers that its outcome is unknown. `elsewhere`: the child is on a Node this client has not registered, so the worker does not list it. */
  const reach = {
    dropped: false,
    elsewhere: false,
    lossy: false,
    unknown: false,
  };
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
        remote = linkAfter(parameters, remote, new Date(now).toISOString());
        return {
          ok: true as const,
          value: recordResult(parameters, remote, records.length),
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
        return { ok: true as const, value: stopResult(held) };
      }),
  };
  /** The fleet as supervision sees it: `local` holds the parent, and `worker` lists the child under it unless the test drops it. */
  const fleetOf = (
    parentCalls: ParentNodeCalls<never> = parent,
    childCalls: ChildNodeCalls<never> = childNode,
  ): SupervisedFleet<never> => {
    const nodes: Record<string, SupervisedNodeCalls<never>> = {
      local: {
        ...parentCalls,
        listChildren: () => Effect.succeed({ ok: true, value: { items: [] } }),
        stopSession: () => Effect.die("The parent's Node holds no child."),
      },
      worker: {
        ...childCalls,
        listChildren: ({ parentSessionId }) =>
          Effect.succeed(
            reach.dropped
              ? silence
              : {
                  ok: true,
                  value: {
                    items:
                      parentSessionId === ROOT.sessionId && !reach.elsewhere
                        ? [held]
                        : [],
                  },
                },
          ),
        record: () => Effect.die("The child's Node records no link."),
      },
    };
    return { names: ["local", "worker"], node: (name) => nodes[name] };
  };
  return {
    asked,
    fleetOf,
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
  underClock(cancelSubtree(fleet.fleetOf(), ROOT), advance);

const reconcile = (fleet: World, advance: Duration.Input) =>
  underClock(reconcileSubtree(fleet.fleetOf(), ROOT), advance);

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

type Walked = SupervisionAnswer<readonly DescendantSupervision[]>;

/** Every line of a walk. */
const lines = (answer: Walked): readonly DescendantSupervision[] => {
  assert.equal(answer.ok, true);
  return answer.ok ? answer.value : [];
};

/** The lines for the children of `session_parent`, without that parent's name. */
const outcomes = (answer: Walked): readonly ChildSupervision[] =>
  lines(answer).flatMap((line) => {
    if (!("sessionId" in line)) return [];
    const { parentSessionId, ...outcome } = line;
    assert.equal(parentSessionId, ROOT.sessionId);
    return [outcome];
  });

void test("a reachable child's Node stops it on the first attempt and nothing is orphaned", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet));
  const done = outcomes(await cancel(fleet, "0 millis"));
  assert.deepEqual(done, [
    {
      node: "worker",
      outcome: "stopped",
      sessionId: "session_child",
      state: "stopped",
    },
  ]);
  // One show and one stop, then a read of the child's own links.
  assert.deepEqual(fleet.asked, ["0 show", "0 stop at 1", "0 show"]);
  assert.deepEqual(
    fleet.records.map(({ outcome }) => outcome),
    ["linked"],
  );
});

void test("a dropped child's Node is retried with backoff and the child is marked orphaned at the 12 s deadline, never stopped", async () => {
  const fleet = world();
  await Effect.runPromise(link(fleet));
  fleet.reach.dropped = true;
  const walked = await cancel(fleet, "12 seconds");
  const done = outcomes(walked);
  // The pass names the Node that could not list its children once, beside its child.
  assert.deepEqual(
    lines(walked).filter((line) => !("sessionId" in line)),
    [{ error: silence.error, node: "worker" }],
  );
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
  await cancel(fleet, "12 seconds");
  const silent = outcomes(await reconcile(fleet, "12 seconds"));
  assert.deepEqual(
    silent.map(({ outcome }) => outcome),
    ["unreachable"],
  );
  fleet.reach.dropped = false;
  fleet.asked.length = 0;
  const back = outcomes(await reconcile(fleet, "0 millis"));
  assert.deepEqual(back, [
    {
      node: "worker",
      outcome: "reconciled",
      sessionId: "session_child",
      state: "stopped",
    },
  ]);
  assert.deepEqual(fleet.asked, ["0 show", "0 stop at 1", "0 show"]);
  assert.deepEqual(
    fleet.records.map(({ outcome, state }) => [outcome, state]),
    [
      ["linked", undefined],
      ["orphaned", undefined],
      ["reconciled", "stopped"],
    ],
  );
  assert.deepEqual(lines(await reconcile(fleet, "0 millis")), []);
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
      cancelSubtree(fleet.fleetOf(fleet.parent, refusing), ROOT),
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

void test("a child on a Node name this client has not registered, which no Node it reaches lists, is orphaned at once, never stopped", async () => {
  const fleet = world();
  fleet.reach.elsewhere = true;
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
  fleet.reach.elsewhere = true;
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
    await underClock(cancelSubtree(fleet.fleetOf(parent), ROOT), "12 seconds"),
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
    await underClock(reconcileSubtree(fleet.fleetOf(parent), ROOT), "0 millis"),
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
  // The state read that reconciles it, then a read of its own links: no stop.
  assert.deepEqual(fleet.asked, ["0 show", "0 show"]);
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
  const sent: SupervisedResume[] = [];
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

void test("a resume that carries its own parent claim past resumeSupervised does not typecheck, in any shape", async () => {
  const sent: unknown[] = [];
  const client: Pick<LocalNodeClient, "resumeSession"> = {
    resumeSession: (parameters) => {
      sent.push(parameters);
      return Promise.reject(new Error("No Node in this test."));
    },
  };
  const options = { messageId: "request_resume" };
  const method = "resumeSession";
  const alias = client.resumeSession;
  // Nothing at run time stops these: each unused directive below fails the build of this file.
  await Promise.allSettled([
    client.resumeSession(
      // @ts-expect-error a claim written in the call
      { ...resume, parent: forged, sessionId: "session_child" },
      options,
    ),
    // @ts-expect-error a claim built in a variable
    client.resumeSession(askedToResume, options),
    // @ts-expect-error the method named by a variable
    client[method](askedToResume, options),
    // @ts-expect-error the method under an alias
    alias(askedToResume, options),
    // @ts-expect-error a claim carried by a spread
    client.resumeSession({ ...askedToResume }, options),
    // A client sends a resume itself when it carries no claim, and no other.
    client.resumeSession({ ...resume, sessionId: "session_child" }, options),
  ]);
  assert.equal(sent.length, 6);
});

/**
 * One Session of a scripted subtree: the Node that holds it, its parent, and
 * whether that parent's Node recorded it as a child on another Node.
 * `recordedAs` is the Node name in that record when it differs from the name
 * this client reaches the Node by.
 */
type Planted = {
  readonly id: string;
  readonly linked?: boolean;
  readonly node: string;
  readonly parent?: string;
  readonly recordedAs?: string;
  readonly state?: Session["state"];
};

const busy: ProtocolError = {
  code: "storage_conflict",
  message: "The Session changed: read it again.",
  retryable: true,
};

/**
 * A scripted fleet of Nodes that hold a subtree. `asked` names each list and
 * stop with its Node; `down` holds the Nodes that give no reply, `refusing`
 * the Sessions whose stop a Node refuses, `busyOnce` those it refuses once,
 * `answering` the error each stop of a Session gets instead.
 * A stop takes `inFlight.takes` milliseconds of the test clock, and
 * `inFlight.most` is the highest count of stops under way at once.
 */
const tree = (
  planted: readonly Planted[],
  names: readonly string[] = ["local", "worker"],
) => {
  const asked: string[] = [];
  const down = new Set<string>();
  const refusing = new Set<string>();
  const busyOnce = new Set<string>();
  const answering = new Map<string, ProtocolError>();
  const inFlight = { most: 0, now: 0, takes: 0 };
  const underWay = Effect.gen(function* () {
    inFlight.now += 1;
    inFlight.most = Math.max(inFlight.most, inFlight.now);
    yield* Effect.sleep(inFlight.takes);
    inFlight.now -= 1;
  });
  const records: (Omit<SessionSpawnRecordParameters, "commandId"> & {
    readonly on: string;
  })[] = [];
  const sessions = new Map(
    planted.map(({ id, parent, state = "running" }): [string, Session] => [
      id,
      {
        ...topLevel,
        id,
        state,
        ...(parent === undefined ? {} : { parentSessionId: parent }),
      },
    ]),
  );
  const links = planted.reduce(
    (all, { id, linked, node, parent, recordedAs = node }) =>
      linked === true && parent !== undefined
        ? all.set(parent, [
            ...(all.get(parent) ?? []),
            { linkedAt: at, node: recordedAs, sessionId: id, state: "linked" },
          ])
        : all,
    new Map<string, readonly SessionRemoteChild[]>(),
  );
  const heldOn = (name: string, parentSessionId: string) =>
    planted
      .filter((session) => session.node === name)
      .filter((session) => session.parent === parentSessionId)
      .flatMap(({ id }) => sessions.get(id) ?? []);
  const callsOf = (name: string): SupervisedNodeCalls<never> => ({
    listChildren: ({ afterCursor, limit, parentSessionId }) =>
      Effect.sync(() => {
        const after = afterCursor === undefined ? "" : ` after ${afterCursor}`;
        asked.push(`${name} list ${parentSessionId}${after}`);
        if (down.has(name)) return silence;
        const all = heldOn(name, parentSessionId);
        const next = Number(afterCursor ?? 0) + limit;
        return {
          ok: true,
          value: {
            items: all.slice(next - limit, next),
            ...(next < all.length ? { nextCursor: String(next) } : {}),
          },
        };
      }),
    record: (parameters) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        records.push({ ...parameters, on: name });
        const under = links.get(parameters.parentSessionId) ?? [];
        const remote = linkAfter(
          parameters,
          under.find(
            ({ sessionId }) => sessionId === parameters.childSessionId,
          ),
          new Date(now).toISOString(),
        );
        links.set(parameters.parentSessionId, [
          ...under.filter(({ sessionId }) => sessionId !== remote.sessionId),
          remote,
        ]);
        return {
          ok: true as const,
          value: recordResult(parameters, remote, records.length),
        };
      }),
    showSession: (sessionId) =>
      Effect.sync(() => {
        if (down.has(name)) return silence;
        const session = sessions.get(sessionId);
        const holder = planted.find(({ id }) => id === sessionId)?.node;
        if (session === undefined || holder !== name) return notHeld;
        const remoteChildren = links.get(sessionId);
        return {
          ok: true,
          value: {
            method: "session.show",
            session,
            ...(remoteChildren === undefined ? {} : { remoteChildren }),
          },
        };
      }),
    stopSession: ({ sessionId }) =>
      Effect.andThen(
        inFlight.takes === 0 ? Effect.void : underWay,
        Effect.sync((): SupervisionAnswer<SessionStopResult> => {
          asked.push(`${name} stop ${sessionId}`);
          if (down.has(name)) return silence;
          if (refusing.has(sessionId) || busyOnce.delete(sessionId))
            return { error: busy, ok: false };
          const scripted = answering.get(sessionId);
          if (scripted !== undefined) return { error: scripted, ok: false };
          const session = sessions.get(sessionId);
          if (session === undefined) return notHeld;
          const stopped: Session = {
            ...session,
            revision: String(Number(session.revision) + 1),
            state: "stopped",
          };
          sessions.set(sessionId, stopped);
          return { ok: true, value: stopResult(stopped) };
        }),
      ),
  });
  const fleet: SupervisedFleet<never> = {
    names,
    node: (name) => (names.includes(name) ? callsOf(name) : undefined),
  };
  return {
    answering,
    asked,
    busyOnce,
    down,
    fleet,
    inFlight,
    records,
    refusing,
    state: (id: string) => sessions.get(id)?.state,
    stops: () => asked.filter((call) => call.includes(" stop ")).toSorted(),
  };
};

const root: Planted = { id: ROOT.sessionId, node: "local" };

/** A parent with one child, which has an idle grandchild on its own Node and a running one on another. */
const family: readonly Planted[] = [
  root,
  { id: "session_child", node: "local", parent: ROOT.sessionId },
  { id: "grand_idle", node: "local", parent: "session_child", state: "idle" },
  { id: "grand_far", linked: true, node: "worker", parent: "session_child" },
];

const stoppedOn = (node: string, sessionId: string, parentSessionId: string) =>
  ({
    node,
    outcome: "stopped",
    parentSessionId,
    sessionId,
    state: "stopped",
  }) as const;

void test("the cancel reaches every level: an idle and a running grandchild get one stop each, named with their own parent and Node", async () => {
  const nodes = tree(family);
  const done = lines(await underClock(cancelSubtree(nodes.fleet, ROOT), 0));
  assert.deepEqual(done, [
    stoppedOn("local", "session_child", ROOT.sessionId),
    stoppedOn("local", "grand_idle", "session_child"),
    stoppedOn("worker", "grand_far", "session_child"),
  ]);
  assert.deepEqual(nodes.stops(), [
    "local stop grand_idle",
    "local stop session_child",
    "worker stop grand_far",
  ]);
  assert.deepEqual(nodes.records, []);
});

void test("a Session that had ended is passed through, not named: the child it left running is still stopped", async () => {
  const nodes = tree([
    root,
    { ...family[1], id: "session_child", node: "local", state: "stopped" },
    { id: "grand_left", node: "worker", parent: "session_child" },
  ]);
  const done = lines(await underClock(cancelSubtree(nodes.fleet, ROOT), 0));
  assert.deepEqual(done, [stoppedOn("worker", "grand_left", "session_child")]);
  assert.deepEqual(nodes.stops(), ["worker stop grand_left"]);
});

void test("a grandchild whose Node is down is named and orphaned on its own parent's Node, never stopped; reconciliation stops it once", async () => {
  const nodes = tree(family);
  nodes.down.add("worker");
  const done = lines(
    await underClock(cancelSubtree(nodes.fleet, ROOT), "12 seconds"),
  );
  assert.deepEqual(done, [
    { error: silence.error, node: "worker" },
    stoppedOn("local", "session_child", ROOT.sessionId),
    stoppedOn("local", "grand_idle", "session_child"),
    {
      error: {
        code: "node_unavailable",
        message: "Node worker did not answer within 12 seconds.",
        retryable: true,
      },
      node: "worker",
      orphanedAt: "1970-01-01T00:00:12.000Z",
      outcome: "orphaned",
      parentSessionId: "session_child",
      sessionId: "grand_far",
    },
  ]);
  assert.equal(nodes.state("grand_far"), "running");
  assert.deepEqual(nodes.records, [
    {
      childSessionId: "grand_far",
      node: "worker",
      on: "local",
      outcome: "orphaned",
      parentSessionId: "session_child",
    },
  ]);
  // The pass names the Node that gave no answer once, not once per level.
  assert.deepEqual(
    nodes.asked.filter((call) => call.startsWith("worker list")),
    ["worker list session_parent"],
  );
  nodes.down.clear();
  nodes.asked.length = 0;
  const back = lines(await underClock(reconcileSubtree(nodes.fleet, ROOT), 0));
  assert.deepEqual(back, [
    {
      node: "worker",
      outcome: "reconciled",
      parentSessionId: "session_child",
      sessionId: "grand_far",
      state: "stopped",
    },
  ]);
  assert.deepEqual(nodes.stops(), ["worker stop grand_far"]);
  assert.deepEqual(
    nodes.records.map(({ on, outcome, parentSessionId, state }) => [
      on,
      outcome,
      parentSessionId,
      state,
    ]),
    [
      ["local", "orphaned", "session_child", undefined],
      ["local", "reconciled", "session_child", "stopped"],
    ],
  );
  assert.deepEqual(
    lines(await underClock(reconcileSubtree(nodes.fleet, ROOT), 0)),
    [],
  );
});

void test("what only an orphan's silent Node knows below it is not named by the cancel, and reconciliation cancels it with the orphan, one stop each", async () => {
  const nodes = tree([
    root,
    { id: "session_far", linked: true, node: "worker", parent: ROOT.sessionId },
    { id: "grand_under", node: "worker", parent: "session_far", state: "idle" },
    { id: "session_near", node: "local", parent: ROOT.sessionId },
  ]);
  nodes.down.add("worker");
  nodes.refusing.add("session_near");
  const done = lines(
    await underClock(cancelSubtree(nodes.fleet, ROOT), "12 seconds"),
  );
  assert.deepEqual(
    done.map((line) => [
      "sessionId" in line ? line.sessionId : line.node,
      "outcome" in line ? line.outcome : line.error.code,
    ]),
    [
      ["worker", "node_unavailable"],
      ["session_near", "refused"],
      ["session_far", "orphaned"],
    ],
  );
  nodes.down.clear();
  nodes.asked.length = 0;
  // The walk lists an orphan's children on the orphan's own Node, also when the client names the parent's Node alone.
  const narrow = { ...nodes.fleet, names: ["local"] };
  const back = lines(await underClock(reconcileSubtree(narrow, ROOT), 0));
  assert.deepEqual(back, [
    {
      node: "worker",
      outcome: "reconciled",
      parentSessionId: ROOT.sessionId,
      sessionId: "session_far",
      state: "stopped",
    },
    stoppedOn("worker", "grand_under", "session_far"),
  ]);
  // A child the cancel's own Node refused is no orphan: reconciliation leaves it.
  assert.deepEqual(nodes.stops(), [
    "worker stop grand_under",
    "worker stop session_far",
  ]);
  assert.equal(nodes.state("session_near"), "running");
  assert.deepEqual(
    lines(await underClock(reconcileSubtree(nodes.fleet, ROOT), 0)),
    [],
  );
});

void test("a grandchild its Node refuses to stop is named with that refusal, and the rest of the subtree still stops", async () => {
  const nodes = tree(family);
  nodes.refusing.add("grand_idle");
  const done = lines(await underClock(cancelSubtree(nodes.fleet, ROOT), 0));
  assert.deepEqual(done, [
    stoppedOn("local", "session_child", ROOT.sessionId),
    {
      error: busy,
      node: "local",
      outcome: "refused",
      parentSessionId: "session_child",
      sessionId: "grand_idle",
    },
    stoppedOn("worker", "grand_far", "session_child"),
  ]);
  assert.equal(nodes.state("grand_idle"), "idle");
});

void test("a child both listed by its Node and recorded by its parent's Node is asked once, through the retried cancel, and named once", async () => {
  const nodes = tree([
    root,
    { id: "session_child", linked: true, node: "worker", parent: root.id },
  ]);
  nodes.busyOnce.add("session_child");
  const done = lines(
    await underClock(cancelSubtree(nodes.fleet, ROOT), "250 millis"),
  );
  // One stop at the listed revision would have reported the busy answer.
  assert.deepEqual(done, [
    stoppedOn("worker", "session_child", ROOT.sessionId),
  ]);
  assert.deepEqual(nodes.stops(), [
    "worker stop session_child",
    "worker stop session_child",
  ]);
});

/** A child on the worker that the parent's Node recorded under another Node name. */
const recordedElsewhere = (recordedAs: string): readonly Planted[] => [
  root,
  {
    id: "session_child",
    linked: true,
    node: "worker",
    parent: root.id,
    recordedAs,
  },
];

void test("a child recorded under a Node name this client has not registered is stopped once on the Node that lists it, named once, and not orphaned", async () => {
  const nodes = tree(recordedElsewhere("desk"));
  const done = lines(await underClock(cancelSubtree(nodes.fleet, ROOT), 0));
  // The line keeps the Node name the parent's Node recorded.
  assert.deepEqual(done, [stoppedOn("desk", "session_child", ROOT.sessionId)]);
  assert.deepEqual(nodes.stops(), ["worker stop session_child"]);
  assert.equal(nodes.state("session_child"), "stopped");
  assert.deepEqual(nodes.records, []);
});

void test("a child recorded on a registered Node that does not hold it is stopped on the Node that lists it, not refused as unknown", async () => {
  const nodes = tree(recordedElsewhere("spare"), ["local", "worker", "spare"]);
  const done = lines(await underClock(cancelSubtree(nodes.fleet, ROOT), 0));
  assert.deepEqual(done, [stoppedOn("spare", "session_child", ROOT.sessionId)]);
  assert.deepEqual(nodes.stops(), ["worker stop session_child"]);
  assert.deepEqual(nodes.records, []);
});

void test("the walk reads every page of a Session's children, not the first alone", async () => {
  const children = ["a", "b", "c", "d", "e"].map((name) => ({
    id: `session_${name}`,
    node: "local",
    parent: root.id,
  }));
  const nodes = tree([root, ...children]);
  const done = lines(await underClock(cancelSubtree(nodes.fleet, ROOT, 2), 0));
  assert.deepEqual(
    done,
    children.map(({ id }) => stoppedOn("local", id, ROOT.sessionId)),
  );
  assert.deepEqual(
    nodes.asked.filter((call) => call.startsWith("local list session_parent")),
    [
      "local list session_parent",
      "local list session_parent after 2",
      "local list session_parent after 4",
    ],
  );
});

void test("a level sends the single stops of listed children four at a time, and the retried cancels of recorded children together", async () => {
  const wide = (linked: boolean) =>
    ["a", "b", "c", "d", "e", "f"].map((name) => ({
      id: `session_${name}`,
      linked,
      node: "worker",
      parent: root.id,
    }));
  const listed = tree([root, ...wide(false)]);
  listed.inFlight.takes = 1000;
  const single = await underClock(cancelSubtree(listed.fleet, ROOT), 2000);
  assert.equal(lines(single).length, 6);
  assert.equal(listed.inFlight.most, 4);
  const recordedToo = tree([root, ...wide(true)]);
  recordedToo.inFlight.takes = 1000;
  const retried = await underClock(
    cancelSubtree(recordedToo.fleet, ROOT),
    1000,
  );
  assert.equal(lines(retried).length, 6);
  assert.equal(recordedToo.inFlight.most, 6);
});

void test("a Session deeper than the spawn depth bound is refused, not asked, and nothing below it is listed", async () => {
  const chain = Array.from({ length: 9 }, (_unused, index) => ({
    id: `deep_${String(index + 1)}`,
    node: "local",
    parent: index === 0 ? root.id : `deep_${String(index)}`,
  }));
  const nodes = tree([root, ...chain]);
  const done = lines(await underClock(cancelSubtree(nodes.fleet, ROOT), 0));
  assert.deepEqual(done, [
    ...chain
      .slice(0, 8)
      .map(({ id, parent }) => stoppedOn("local", id, parent)),
    {
      error: {
        code: "spawn_depth_exceeded",
        message: "Session deep_9 was not asked: it is more than 8 spawns down.",
        retryable: false,
      },
      node: "local",
      outcome: "refused",
      parentSessionId: "deep_8",
      sessionId: "deep_9",
    },
  ]);
  assert.equal(nodes.state("deep_9"), "running");
  assert.equal(nodes.asked.includes("local list deep_9"), false);
});

void test("a Session that is its own ancestor is refused, not walked again", async () => {
  const nodes = tree([
    { ...root, parent: "session_child" },
    { id: "session_child", node: "local", parent: root.id },
  ]);
  const done = lines(await underClock(cancelSubtree(nodes.fleet, ROOT), 0));
  assert.deepEqual(done, [
    stoppedOn("local", "session_child", ROOT.sessionId),
    {
      error: {
        code: "spawn_depth_exceeded",
        message:
          "Session session_parent was not asked: this subtree holds it twice.",
        retryable: false,
      },
      node: "local",
      outcome: "refused",
      parentSessionId: "session_child",
      sessionId: "session_parent",
    },
  ]);
  assert.deepEqual(nodes.stops(), ["local stop session_child"]);
});

const stoppedRoot: Planted = { ...root, state: "stopped" };

/**
 * A child on `local` with two grandchildren its Node recorded on the worker:
 * one whose own children are there too, a running one and an idle one.
 */
const busyFamily: readonly Planted[] = [
  stoppedRoot,
  { id: "session_child", node: "local", parent: ROOT.sessionId },
  { id: "grand_busy", linked: true, node: "worker", parent: "session_child" },
  { id: "grand_done", linked: true, node: "worker", parent: "session_child" },
  { id: "great_run", node: "worker", parent: "grand_done" },
  { id: "great_idle", node: "worker", parent: "grand_done", state: "idle" },
];

const refusedOn = (node: string, sessionId: string, parentSessionId: string) =>
  ({
    error: busy,
    node,
    outcome: "refused",
    parentSessionId,
    sessionId,
  }) as const;

void test("a Session that answers every stop busy until the deadline is refused with its Node's code, never orphaned, and its Node is still asked: the Sessions below its stopped sibling get one stop each", async () => {
  const nodes = tree(busyFamily);
  nodes.refusing.add("grand_busy");
  const done = lines(
    await underClock(cancelSubtree(nodes.fleet, ROOT), "12 seconds"),
  );
  assert.deepEqual(done, [
    stoppedOn("local", "session_child", ROOT.sessionId),
    refusedOn("worker", "grand_busy", "session_child"),
    stoppedOn("worker", "grand_done", "session_child"),
    stoppedOn("worker", "great_run", "grand_done"),
    stoppedOn("worker", "great_idle", "grand_done"),
  ]);
  // A refusal is the Session's answer: its parent's Node marks no orphan.
  assert.deepEqual(nodes.records, []);
  assert.equal(nodes.state("grand_busy"), "running");
  assert.deepEqual(
    nodes.stops().filter((call) => !call.endsWith("grand_busy")),
    [
      "local stop session_child",
      "worker stop grand_done",
      "worker stop great_idle",
      "worker stop great_run",
    ],
  );
  // Reconciling the stopped parent asks again: the Session that was busy stops once, and no other gets a second stop.
  nodes.refusing.clear();
  nodes.asked.length = 0;
  assert.deepEqual(
    lines(await underClock(reconcileSubtree(nodes.fleet, ROOT), 0)),
    [stoppedOn("worker", "grand_busy", "session_child")],
  );
  assert.deepEqual(
    lines(await underClock(reconcileSubtree(nodes.fleet, ROOT), 0)),
    [],
  );
  assert.deepEqual(nodes.stops(), ["worker stop grand_busy"]);
});

void test("the walk goes past a refusal, retryable or not: the Sessions below the one that refused and below its siblings are still asked, on its Node too", async () => {
  const denied: ProtocolError = {
    code: "permission_denied",
    message: "This client may not stop the Session.",
    retryable: false,
  };
  const nodes = tree([
    root,
    { id: "session_near", node: "local", parent: ROOT.sessionId },
    { id: "session_far", linked: true, node: "worker", parent: root.id },
    { id: "grand_near", node: "local", parent: "session_near" },
    { id: "grand_far", node: "worker", parent: "session_far" },
    { id: "great_far", node: "worker", parent: "grand_far", state: "idle" },
  ]);
  nodes.refusing.add("session_near");
  nodes.answering.set("session_far", denied);
  const done = lines(await underClock(cancelSubtree(nodes.fleet, ROOT), 0));
  assert.deepEqual(done, [
    refusedOn("local", "session_near", ROOT.sessionId),
    { ...refusedOn("worker", "session_far", ROOT.sessionId), error: denied },
    stoppedOn("local", "grand_near", "session_near"),
    stoppedOn("worker", "grand_far", "session_far"),
    stoppedOn("worker", "great_far", "grand_far"),
  ]);
  assert.deepEqual(nodes.records, []);
});

/** The fleet of `nodes`, whose worker goes silent once it has answered `call`. */
const droppingAfter = (
  nodes: ReturnType<typeof tree>,
  call: "listChildren" | "stopSession",
): SupervisedFleet<never> => ({
  ...nodes.fleet,
  node: (name) => {
    const calls = nodes.fleet.node(name);
    if (calls === undefined || name !== "worker") return calls;
    const drop = Effect.sync(() => nodes.down.add("worker"));
    return {
      ...calls,
      listChildren: (page) =>
        call === "listChildren"
          ? Effect.tap(calls.listChildren(page), () => drop)
          : calls.listChildren(page),
      stopSession: (input) =>
        call === "stopSession"
          ? Effect.tap(calls.stopSession(input), () => drop)
          : calls.stopSession(input),
    };
  },
});

void test("a child its Node listed, then gave no reply to the stop of, is unreachable with that silence, never stopped, and its Node is asked no more", async () => {
  const nodes = tree([
    root,
    { id: "session_far", node: "worker", parent: ROOT.sessionId },
    { id: "grand_far", node: "worker", parent: "session_far" },
  ]);
  const done = lines(
    await underClock(
      cancelSubtree(droppingAfter(nodes, "listChildren"), ROOT),
      0,
    ),
  );
  assert.deepEqual(done, [
    {
      error: silence.error,
      node: "worker",
      outcome: "unreachable",
      parentSessionId: ROOT.sessionId,
      sessionId: "session_far",
    },
  ]);
  assert.equal(nodes.state("session_far"), "running");
  assert.deepEqual(
    nodes.asked.filter((call) => call.startsWith("worker")),
    ["worker list session_parent", "worker stop session_far"],
  );
});

void test("a stop whose outcome is unknown is silence, not a refusal: a listed child is unreachable with it, and its Node is asked no more", async () => {
  const listed = tree([
    root,
    { id: "session_far", node: "worker", parent: ROOT.sessionId },
    { id: "grand_far", node: "worker", parent: "session_far" },
  ]);
  listed.answering.set("session_far", outcomeUnknown.error);
  assert.deepEqual(
    lines(await underClock(cancelSubtree(listed.fleet, ROOT), 0)),
    [
      {
        error: outcomeUnknown.error,
        node: "worker",
        outcome: "unreachable",
        parentSessionId: ROOT.sessionId,
        sessionId: "session_far",
      },
    ],
  );
  assert.deepEqual(
    listed.asked.filter((call) => call.startsWith("worker")),
    ["worker list session_parent", "worker stop session_far"],
  );
});

void test("reconciling a stopped parent asks the Nodes again: what a Node that answered one level and dropped before the next left running is named while that Node is silent, then stopped once", async () => {
  const nodes = tree([
    stoppedRoot,
    { id: "session_far", node: "worker", parent: ROOT.sessionId },
    { id: "grand_left", node: "worker", parent: "session_far" },
    { id: "great_left", node: "worker", parent: "grand_left", state: "idle" },
  ]);
  const unlisted = { error: silence.error, node: "worker" };
  assert.deepEqual(
    lines(
      await underClock(
        cancelSubtree(droppingAfter(nodes, "stopSession"), ROOT),
        0,
      ),
    ),
    [stoppedOn("worker", "session_far", ROOT.sessionId), unlisted],
  );
  // No orphan mark points at what still runs: the listing Node is the authority.
  assert.deepEqual(nodes.records, []);
  assert.equal(nodes.state("grand_left"), "running");
  assert.deepEqual(
    lines(await underClock(reconcileSubtree(nodes.fleet, ROOT), 0)),
    [unlisted],
  );
  nodes.down.clear();
  nodes.asked.length = 0;
  assert.deepEqual(
    lines(await underClock(reconcileSubtree(nodes.fleet, ROOT), 0)),
    [
      stoppedOn("worker", "grand_left", "session_far"),
      stoppedOn("worker", "great_left", "grand_left"),
    ],
  );
  assert.deepEqual(
    lines(await underClock(reconcileSubtree(nodes.fleet, ROOT), 0)),
    [],
  );
  // One stop each: the second pass sends none.
  assert.deepEqual(nodes.stops(), [
    "worker stop grand_left",
    "worker stop great_left",
  ]);
});

void test("reconciling a stopped parent marks a recorded child whose Node is silent orphaned, and names a Session that still refuses with its Node's code", async () => {
  const nodes = tree([
    stoppedRoot,
    { id: "session_far", linked: true, node: "worker", parent: root.id },
    { id: "session_near", node: "local", parent: ROOT.sessionId },
  ]);
  nodes.down.add("worker");
  nodes.refusing.add("session_near");
  const done = lines(
    await underClock(reconcileSubtree(nodes.fleet, ROOT), "12 seconds"),
  );
  assert.deepEqual(
    done.map((line) => [
      "sessionId" in line ? line.sessionId : line.node,
      "outcome" in line ? line.outcome : line.error.code,
      line.error?.code,
    ]),
    [
      ["worker", "node_unavailable", "node_unavailable"],
      ["session_near", "refused", "storage_conflict"],
      ["session_far", "orphaned", "node_unavailable"],
    ],
  );
  assert.deepEqual(
    nodes.records.map(({ childSessionId, outcome }) => [
      childSessionId,
      outcome,
    ]),
    [["session_far", "orphaned"]],
  );
});

void test("reconciling a parent that still runs stops nothing below it", async () => {
  const nodes = tree(family);
  assert.deepEqual(
    lines(await underClock(reconcileSubtree(nodes.fleet, ROOT), 0)),
    [],
  );
  assert.deepEqual(nodes.stops(), []);
});

/** A client over a transport that records each request that left the SDK and answers none. */
const leaving = () => {
  const left: unknown[] = [];
  const transport = {
    request: (envelope: { readonly payload: unknown }) => {
      left.push(envelope.payload);
      return Promise.reject(new Error("No Node in this test."));
    },
  };
  return { client: createLocalNodeClient(transport), left, transport };
};

/** The words of a resume's refusal before it left the SDK, or `sent`. */
const refusalOf = async (resumed: Promise<unknown>): Promise<string> => {
  const [outcome] = await Promise.allSettled([resumed]);
  return outcome.status === "rejected" && outcome.reason instanceof Error
    ? outcome.reason.message
    : "sent";
};

const NOT_SUPERVISED =
  "A session.resume carries a parent claim that resumeSupervised did not make for it.";

void test("a resume that carries a parent claim leaves the SDK only from resumeSupervised: no cast, untyped call or request built by hand gets one past the request boundary", async () => {
  const { client, left, transport } = leaving();
  const options = { messageId: "request_resume" };
  type Aliased = SupervisedResumeClaim;
  const untyped: unknown = Reflect.get(client, "resumeSession");
  const shapes: readonly (readonly [string, Promise<unknown>])[] = [
    [
      "a cast of the whole request",
      client.resumeSession(askedToResume as SessionResumeRequest, options),
    ],
    [
      "a cast through a type alias",
      client.resumeSession(
        { ...resume, parent: forged as Aliased, sessionId: "session_child" },
        options,
      ),
    ],
    [
      "a request built by hand",
      createMaiaClient(transport).request({
        inputSchema: localNodeRequestPayloadSchema,
        messageId: options.messageId,
        outputSchema: { parse: (value: unknown) => value },
        payload: { method: "session.resume", parameters: askedToResume },
      }),
    ],
    [
      "the method named by a variable, with no types",
      Promise.resolve(
        typeof untyped === "function"
          ? Reflect.apply(untyped, client, [askedToResume, options])
          : undefined,
      ),
    ],
  ];
  const refused = await Promise.all(
    shapes.map(
      async ([shape, resumed]) => [shape, await refusalOf(resumed)] as const,
    ),
  );
  assert.deepEqual(
    refused,
    shapes.map(([shape]) => [shape, NOT_SUPERVISED]),
  );
  assert.deepEqual(left, []);
});

void test("the supervised path's own claim leaves once, for the Session it was made for, and a resume with no claim leaves as before", async () => {
  const { client, left } = leaving();
  const options = { messageId: "request_resume" };
  const plain = { ...resume, sessionId: "session_child" };
  // What a client that supervises nothing sends: no claim, so its Node decides.
  await refusalOf(client.resumeSession(plain, options));
  assert.deepEqual(left, [{ method: "session.resume", parameters: plain }]);
  left.length = 0;
  const kept: SupervisedResume[] = [];
  const elsewhere: string[] = [];
  const ended = resuming(child("failed"));
  await Effect.runPromise(
    resumeSupervised(
      {
        ...ended.calls,
        resumeSession: (resumed) =>
          Effect.promise(async () => {
            kept.push(resumed);
            elsewhere.push(
              await refusalOf(
                client.resumeSession(
                  { ...resumed, ...resume, sessionId: "session_other" },
                  options,
                ),
              ),
            );
            await refusalOf(
              client.resumeSession({ ...resumed, ...resume }, options),
            );
            return { ok: true as const, value: "resumed" };
          }),
      },
      askedToResume,
    ),
  );
  assert.deepEqual(elsewhere, [NOT_SUPERVISED]);
  assert.deepEqual(left, [
    {
      method: "session.resume",
      parameters: { ...resume, parent: claim, sessionId: "session_child" },
    },
  ]);
  // Once the pass has ended, the claim it made opens nothing.
  const [after] = kept;
  assert.ok(after !== undefined);
  assert.equal(
    await refusalOf(client.resumeSession({ ...after, ...resume }, options)),
    NOT_SUPERVISED,
  );
  assert.equal(left.length, 1);
});

void test("a parent its Node does not show refuses the whole pass", async () => {
  const nodes = tree([]);
  assert.deepEqual(
    await underClock(cancelSubtree(nodes.fleet, ROOT), 0),
    notHeld,
  );
  assert.deepEqual(
    await underClock(reconcileSubtree(nodes.fleet, ROOT), 0),
    notHeld,
  );
  assert.deepEqual(nodes.asked, []);
});
