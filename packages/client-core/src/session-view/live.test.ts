import assert from "node:assert/strict";
import test from "node:test";

import type { SessionAttachFrame } from "@maiaos/sdk";
import { Deferred, type Duration, Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";

import { CockpitError } from "../cockpit/index.js";
import {
  attachedFrame,
  errorFrame,
  everyItemKind,
  recordFields,
  recordsFrame,
  resyncFrame,
  synchronizedFrame,
} from "../testing/attach-frames.js";
import { makeFakeNode } from "../testing/fake-node.js";

import type { SessionAttach, SessionAttachRequest } from "./live.js";
import { makeSessionView, type SessionView } from "./session-view.js";
import { finalTextTimeline } from "./timeline.js";

const SESSION = "session_0_1";
const TURN = "turn_live";

/** Lets forked fibers and resolved SDK promises run under the TestClock. */
const settle = Effect.forEach(
  Array.from({ length: 20 }),
  () =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          setImmediate(resolve);
        }),
    ).pipe(Effect.andThen(Effect.yieldNow)),
  { discard: true },
);

type Script = Stream.Stream<SessionAttachFrame, CockpitError>;

/** Answers each attachment with the next script and records its request. */
const scriptedAttach = (scripts: readonly Script[]) => {
  const requests: SessionAttachRequest[] = [];
  const attach: SessionAttach = (request) => {
    requests.push(request);
    return scripts[requests.length - 1] ?? Stream.never;
  };
  return { attach, requests };
};

const lost = (reason: CockpitError["reason"]) =>
  Stream.fail(
    new CockpitError({
      message: "The relay closed.",
      operation: "session.attach",
      reason,
    }),
  );

const setup = (scripts: readonly Script[]) =>
  Effect.gen(function* () {
    const node = makeFakeNode({
      projectsPerWorkspace: 1,
      sessionsPerProject: 2,
      workspaces: 1,
    });
    const session = node.sessions.get(SESSION);
    assert.ok(session);
    node.sessions.set(SESSION, { ...session, state: "running" });
    const { attach, requests } = scriptedAttach(scripts);
    const view = yield* makeSessionView({
      attach,
      client: node.client,
      sessionId: SESSION,
      timeline: finalTextTimeline(node.client),
    });
    return { node, requests, view };
  });

/**
 * Follows until the stream ends or proves unavailable; the follow fiber
 * then waits for a refresh until the test interrupts it.
 */
const followUntilStopped = (view: SessionView) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(view.follow);
    yield* view.changes.pipe(
      Stream.filter(
        (state) =>
          state.live?.status === "ended" ||
          state.live?.status === "unavailable",
      ),
      Stream.take(1),
      Stream.runDrain,
    );
    return fiber;
  });

void test("the live view folds every item kind, reattaches after a resync and stops at an error", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const first = Stream.fromIterable([
        attachedFrame(SESSION),
        recordsFrame(...everyItemKind(SESSION, TURN)),
        synchronizedFrame(19, [
          {
            itemId: "item_17",
            kind: "message",
            sequence: 19,
            text: "The test **fails** because `app` is 1.",
            turnId: TURN,
          },
        ]),
        resyncFrame(),
      ]);
      const second = Stream.fromIterable([
        attachedFrame(SESSION),
        // The reducer drops a replayed record the view already holds.
        recordsFrame({
          ...recordFields({ sequence: 19, sessionId: SESSION, turnId: TURN }),
          delta: " duplicated",
          itemId: "item_17",
          type: "item.delta",
        }),
        recordsFrame(
          {
            ...recordFields({ sequence: 20, sessionId: SESSION, turnId: TURN }),
            item: {
              kind: "message",
              role: "assistant",
              text: "The test fails because `app` is 1.",
            },
            itemId: "item_17",
            status: "interrupted",
            type: "item.completed",
          },
          {
            ...recordFields({ sequence: 21, sessionId: SESSION, turnId: TURN }),
            status: "interrupted",
            type: "turn.completed",
          },
        ),
        synchronizedFrame(21),
        errorFrame("not_found", "The Session is gone."),
      ]);
      const { node, requests, view } = yield* setup([first, second]);
      const following = yield* followUntilStopped(view);
      const state = yield* view.current;
      assert.deepEqual(requests, [
        { sessionId: SESSION },
        { after: { epoch: "instance_one", sequence: 19 }, sessionId: SESSION },
      ]);
      assert.equal(state.live?.status, "ended");
      assert.equal(state.live?.failure, "The Session is gone.");
      assert.equal(state.live?.reattaches, 1);
      const turn = state.live?.view.turns[0];
      assert.equal(turn?.status, "interrupted");
      assert.deepEqual(
        turn?.items.map(({ item, status }) => [item.kind, status]),
        [
          ["message", "completed"],
          ["reasoning", "completed"],
          ["tool_call", "completed"],
          ["command", "completed"],
          ["file_change", "completed"],
          ["error", "completed"],
          ["usage", "completed"],
          ["approval_request", "open"],
          ["message", "interrupted"],
        ],
      );
      assert.equal(
        turn?.items.at(-1)?.text,
        "The test fails because `app` is 1.",
      );
      assert.equal(turn?.items[3]?.text, "1 failing");
      yield* settle;
      const shows = node.calls.filter((call) => call === "session.show");
      // Rereads coalesce: one per burst of turn changes, plus one follow-up.
      assert.ok(shows.length > 0 && shows.length <= 3, String(shows.length));
      yield* Fiber.interrupt(following);
    }),
  ));

void test("a lost relay reattaches after the cursor with backoff and goes live", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const replay = Stream.fromIterable([
        attachedFrame(SESSION),
        recordsFrame({
          ...recordFields({ sequence: 1, sessionId: SESSION, turnId: TURN }),
          type: "turn.started",
        }),
      ]).pipe(Stream.concat(lost("offline")));
      const recovered = Stream.fromIterable([
        attachedFrame(SESSION),
        synchronizedFrame(1),
      ]).pipe(Stream.concat(Stream.never));
      const { requests, view } = yield* setup([replay, recovered]);
      const fiber = yield* Effect.forkChild(view.follow);
      yield* settle;
      assert.equal((yield* view.current).live?.status, "reconnecting");
      assert.equal(requests.length, 1);
      yield* TestClock.adjust("250 millis");
      yield* settle;
      const state = yield* view.current;
      assert.equal(state.live?.status, "live");
      assert.deepEqual(requests[1], {
        after: { epoch: "instance_one", sequence: 1 },
        sessionId: SESSION,
      });
      assert.equal(state.live?.view.turns[0]?.turnId, TURN);
      yield* Fiber.interrupt(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

/** Goes live, stays live for `time`, then loses the relay. */
const liveThenLost = (time: Duration.Input): Script =>
  Stream.fromIterable([attachedFrame(SESSION), synchronizedFrame(0)]).pipe(
    Stream.concat(
      Stream.fromEffect(Effect.sleep(time)).pipe(
        Stream.drain,
        Stream.concat(lost("offline")),
      ),
    ),
  );

const lostBeforeLive: Script = Stream.fromIterable([
  attachedFrame(SESSION),
]).pipe(Stream.concat(lost("offline")));

/** Counts attachments after the follow fiber settles. */
const attempts = (requests: readonly SessionAttachRequest[], count: number) =>
  settle.pipe(
    Effect.andThen(
      Effect.sync(() => {
        assert.equal(requests.length, count);
      }),
    ),
  );

void test("a reconnect that stayed live long enough starts the backoff over", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { requests, view } = yield* setup([
        lostBeforeLive,
        lostBeforeLive,
        liveThenLost("5 seconds"),
      ]);
      const fiber = yield* Effect.forkChild(view.follow);
      yield* attempts(requests, 1);
      yield* TestClock.adjust("250 millis");
      yield* attempts(requests, 2);
      // Two losses in a row before going live: the pause doubles.
      yield* TestClock.adjust("250 millis");
      yield* attempts(requests, 2);
      yield* TestClock.adjust("250 millis");
      yield* attempts(requests, 3);
      // This one stayed live for 5 s before the loss: the pause is 250 ms again.
      yield* TestClock.adjust("5 seconds");
      yield* attempts(requests, 3);
      yield* TestClock.adjust("250 millis");
      yield* attempts(requests, 4);
      assert.equal((yield* view.current).live?.reattaches, 3);
      yield* Fiber.interrupt(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("a Node that drops right after going live keeps backing off", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { requests, view } = yield* setup([
        liveThenLost("4 seconds"),
        liveThenLost("4 seconds"),
        liveThenLost("4 seconds"),
      ]);
      const fiber = yield* Effect.forkChild(view.follow);
      yield* attempts(requests, 1);
      yield* TestClock.adjust("4 seconds");
      yield* attempts(requests, 1);
      yield* TestClock.adjust("250 millis");
      yield* attempts(requests, 2);
      // The first drop came before the 5 s mark, so the pause doubles.
      yield* TestClock.adjust("4 seconds");
      yield* attempts(requests, 2);
      yield* TestClock.adjust("250 millis");
      yield* attempts(requests, 2);
      yield* TestClock.adjust("250 millis");
      yield* attempts(requests, 3);
      yield* Fiber.interrupt(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("refresh attaches an ended stream again after its cursor", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const refused = Stream.fromIterable([
        attachedFrame(SESSION),
        recordsFrame({
          ...recordFields({ sequence: 1, sessionId: SESSION, turnId: TURN }),
          type: "turn.started",
        }),
        synchronizedFrame(1),
        errorFrame("unavailable", "The Node is shutting down."),
      ]);
      const back = Stream.fromIterable([
        attachedFrame(SESSION),
        synchronizedFrame(1),
      ]).pipe(Stream.concat(Stream.never));
      const { requests, view } = yield* setup([refused, back]);
      const following = yield* followUntilStopped(view);
      assert.equal(
        (yield* view.current).live?.failure,
        "The Node is shutting down.",
      );
      yield* view.refresh;
      // The first refresh already marked the stream connecting.
      assert.equal((yield* view.current).live?.status, "connecting");
      yield* view.refresh;
      yield* settle;
      const state = yield* view.current;
      assert.equal(state.live?.status, "live");
      assert.equal(state.live?.failure, undefined);
      assert.equal(state.live?.view.end, undefined);
      assert.deepEqual(requests[1], {
        after: { epoch: "instance_one", sequence: 1 },
        sessionId: SESSION,
      });
      // Refreshing a live stream attaches nothing more.
      yield* view.refresh;
      yield* settle;
      assert.equal(requests.length, 2);
      yield* Fiber.interrupt(following);
    }),
  ));

void test("a new epoch restarts the view from its snapshot", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const before = Stream.fromIterable([
        attachedFrame(SESSION),
        recordsFrame(...everyItemKind(SESSION, TURN)),
        synchronizedFrame(19),
        resyncFrame(),
      ]);
      const restarted = Stream.fromIterable([
        attachedFrame(SESSION, "snapshot", "instance_two"),
        recordsFrame({
          ...recordFields({
            epoch: "instance_two",
            sequence: 3,
            sessionId: SESSION,
            turnId: "turn_after",
          }),
          type: "turn.started",
        }),
        synchronizedFrame(3),
        errorFrame("unavailable", "The Node is shutting down."),
      ]);
      const { view } = yield* setup([before, restarted]);
      const following = yield* followUntilStopped(view);
      const live = (yield* view.current).live;
      assert.deepEqual(
        live?.view.turns.map((turn) => turn.turnId),
        ["turn_after"],
      );
      assert.equal(live?.view.epoch, "instance_two");
      assert.equal(live?.view.sequence, 3);
      yield* Fiber.interrupt(following);
    }),
  ));

void test("without an attach transport the view stays on final text", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { requests, view } = yield* setup([lost("unavailable")]);
      const following = yield* followUntilStopped(view);
      const state = yield* view.current;
      assert.equal(state.live?.status, "unavailable");
      // A refresh never retries a transport this client does not have.
      yield* view.refresh;
      yield* settle;
      assert.equal(requests.length, 1);
      yield* Fiber.interrupt(following);
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 2,
        workspaces: 1,
      });
      const plain = yield* makeSessionView({
        client: node.client,
        sessionId: SESSION,
        timeline: finalTextTimeline(node.client),
      });
      yield* plain.follow;
      assert.equal((yield* plain.current).live, undefined);
    }),
  ));

void test("refresh reads the diff of a coding Session and names its account", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { node, view } = yield* setup([]);
      yield* view.refresh;
      const reading = yield* view.current;
      assert.equal(reading.diff, undefined);
      assert.ok(!node.calls.includes("session.diff"));
      const session = node.sessions.get(SESSION);
      assert.ok(session);
      node.sessions.set(SESSION, {
        ...session,
        executor: { connectionId: "connection_0", kind: "codex-cli" },
        worktree: {
          baseRef: "main",
          baseRevision: "a".repeat(40),
          branch: `maia/${SESSION}`,
          setup: "none",
          state: "active",
        },
      });
      yield* view.refresh;
      const coding = yield* view.current;
      assert.deepEqual(
        coding.diff?.files.map((file) => file.path),
        ["src/app.ts", "README.md"],
      );
      assert.equal(coding.connectionName, "account-0");
      assert.ok(coding.observedAt !== undefined);
      node.failNext("session.diff", "not_found");
      yield* view.refresh;
      const failed = yield* view.current;
      assert.equal(failed.diffError, "refused");
      assert.equal(failed.diff?.totalFiles, 2);
    }),
  ));

void test("an approval answer waits while the native sheet stays open", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 2,
        workspaces: 1,
      });
      // The sheet holds the answer until the person closes it.
      const closed = yield* Deferred.make<boolean>();
      const client: typeof node.client = {
        ...node.client,
        respondToApproval: (request, options) =>
          Effect.runPromise(Deferred.await(closed)).then(() =>
            node.client.respondToApproval(request, options),
          ),
      };
      const view = yield* makeSessionView({
        client,
        sessionId: SESSION,
        timeline: finalTextTimeline(client),
      });
      const answer = yield* Effect.forkChild(
        view.respondApproval(`approval_${SESSION}`, "approve"),
      );
      yield* settle;
      yield* TestClock.adjust("30 seconds");
      yield* settle;
      assert.equal((yield* view.current).notice, undefined);
      yield* Deferred.succeed(closed, true);
      yield* Fiber.join(answer);
      assert.deepEqual((yield* view.current).notice, {
        action: "approve",
        kind: "accepted",
      });
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("approve reads the request, answers bound to its digest and repeats an unknown answer after reading it again", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { node, view } = yield* setup([]);
      const approvalId = `approval_${SESSION}`;
      node.loseNext("approval.respond");
      yield* view.respondApproval(approvalId, "approve");
      const unknown = yield* view.current;
      assert.equal(unknown.notice?.kind, "failed");
      const request = unknown.uncertainApproval;
      assert.equal(request?.requestDigest, `sha256:${"c".repeat(64)}`);
      yield* view.respondApproval(approvalId, "approve");
      const answered = yield* view.current;
      assert.deepEqual(answered.notice, {
        action: "approve",
        kind: "accepted",
      });
      assert.equal(answered.uncertainApproval, undefined);
      assert.deepEqual(
        node.calls.filter((call) => call.startsWith("approval.")),
        [
          "approval.show",
          "approval.respond",
          "approval.show",
          "approval.respond",
        ],
      );
      // A resolved approval is not answered twice; it reads as settled.
      yield* view.respondApproval(approvalId, "deny");
      assert.deepEqual((yield* view.current).notice, {
        kind: "approval-settled",
        status: "approved",
      });
      assert.equal(
        node.calls.filter((call) => call === "approval.respond").length,
        2,
      );
    }),
  ));
