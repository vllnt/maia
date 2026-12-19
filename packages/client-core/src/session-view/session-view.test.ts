import assert from "node:assert/strict";
import test from "node:test";

import {
  type ApprovalRespondParameters,
  MaiaClientError,
  type Turn,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { type FakeNode, makeFakeNode } from "../testing/fake-node.js";

import { makeSessionView, type SessionView } from "./session-view.js";
import { finalTextTimeline, MAX_TIMELINE_TURNS } from "./timeline.js";

const at = "2026-10-02T10:00:00.000Z";

const running = (node: FakeNode, sessionId: string) => {
  const session = node.sessions.get(sessionId);
  assert.ok(session);
  node.sessions.set(sessionId, { ...session, revision: "5", state: "running" });
};

const addTurn = (node: FakeNode, index: number, done: boolean) => {
  const sessionId = "session_0_1";
  const base = {
    createdAt: at,
    id: `turn_seed_${String(index)}`,
    input: { text: `task ${String(index)}`, type: "text" as const },
    revision: "2",
    schemaVersion: 1 as const,
    sessionId,
    sessionRevision: "5",
    updatedAt: at,
  };
  const turn: Turn = done
    ? { ...base, responseText: `done ${String(index)}`, state: "completed" }
    : { ...base, state: "running" };
  node.turns.set(turn.id, turn);
};

const setup = (sessionId = "session_0_1") =>
  Effect.gen(function* () {
    const node = makeFakeNode({
      projectsPerWorkspace: 1,
      sessionsPerProject: 2,
      workspaces: 1,
    });
    running(node, sessionId);
    const view = yield* makeSessionView({
      client: node.client,
      sessionId,
      timeline: finalTextTimeline(node.client),
    });
    return { node, view };
  });

void test("the timeline shows the most recent turns with their final text", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { node, view } = yield* setup();
      Array.from({ length: 130 }, (_, index) => {
        addTurn(node, index, index < 129);
      });
      yield* view.refresh;
      const state = yield* view.current;
      assert.equal(state.session?.state, "running");
      assert.equal(state.turns.length, MAX_TIMELINE_TURNS);
      assert.equal(state.turns.at(-1)?.turnId, "turn_seed_129");
      assert.equal(state.turns.at(-1)?.state, "running");
      assert.equal(state.turns.at(-2)?.responseText, "done 128");
      assert.equal(state.source, "final-text");
      // The head window reads 96 events, never all 130.
      const turnShows = node.calls.filter(
        (call) => call === "turn.show",
      ).length;
      assert.equal(turnShows, MAX_TIMELINE_TURNS);
    }),
  ));

void test("the timeline loads the retained turns across a pruned history", () => {
  const node = makeFakeNode({
    projectsPerWorkspace: 1,
    sessionsPerProject: 2,
    workspaces: 1,
  });
  Array.from({ length: 5 }, (_, index) => {
    addTurn(node, index, true);
  });
  node.prunedEvents.value = 2;
  return Effect.runPromise(
    finalTextTimeline(node.client).load("session_0_1"),
  ).then((loaded) => {
    assert.deepEqual(
      loaded.turns.map((turn) => turn.turnId),
      ["turn_seed_2", "turn_seed_3", "turn_seed_4"],
    );
    assert.equal(loaded.prunedBefore, "3");
  });
});

void test("the view carries the pruned marker and drops it once a read has no hole", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { node, view } = yield* setup();
      Array.from({ length: 130 }, (_, index) => {
        addTurn(node, index, true);
      });
      yield* view.refresh;
      assert.equal("prunedBefore" in (yield* view.current), false);
      // Pruned events older than the 96-event window still mark the view.
      node.prunedEvents.value = 10;
      yield* view.refresh;
      assert.equal((yield* view.current).prunedBefore, "11");
      node.prunedEvents.value = 0;
      yield* view.refresh;
      assert.equal("prunedBefore" in (yield* view.current), false);
    }),
  ));

void test("send uses the exact revision, clears the draft and keeps an uncertain request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { node, view } = yield* setup();
      yield* view.refresh;
      yield* view.send;
      assert.equal(node.turns.size, 0, "an empty draft sends nothing");
      yield* view.setDraft("  write the tests  ");
      node.failNext("turn.send", "outcome_unknown");
      yield* view.send;
      const uncertain = yield* view.current;
      assert.equal(uncertain.notice?.kind, "failed");
      assert.equal(uncertain.uncertainSend?.expectedRevision, "5");
      assert.equal(uncertain.draft, "  write the tests  ");
      yield* view.setDraft("a correction");
      yield* view.send;
      const sent = yield* view.current;
      assert.equal(sent.uncertainSend, undefined);
      assert.deepEqual(sent.notice, { action: "send", kind: "accepted" });
      // The retry repeated the uncertain command; the correction stays a draft.
      assert.deepEqual(
        [...node.turns.values()].map((turn) => turn.input.text),
        ["write the tests"],
      );
      assert.equal(sent.draft, "a correction");
      assert.equal(sent.turns.length, 1);
      node.failNext("turn.send", "confirmation_declined");
      yield* view.send;
      assert.equal((yield* view.current).notice?.kind, "failed");
    }),
  ));

/** Lets the detached wait fiber finish against the in-memory Node. */
const waited = (view: SessionView) =>
  view.current.pipe(
    Effect.tap(() => Effect.yieldNow),
    Effect.repeat({ until: (state) => state.waiting !== true }),
  );

void test("interrupt confirms the exact open turn; wait runs apart and reports settlement", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { node, view } = yield* setup();
      addTurn(node, 1, false);
      yield* view.refresh;
      yield* view.wait(2);
      assert.equal((yield* view.current).waiting, true);
      yield* waited(view);
      assert.equal((yield* view.current).notice?.kind, "still-running");
      assert.equal(node.calls.filter((call) => call === "turn.wait").length, 2);
      yield* view.interrupt;
      assert.equal(
        node.turns.get("turn_seed_1")?.state,
        "running",
        "nothing prepared: no request",
      );
      yield* view.prepareInterrupt;
      const pending = (yield* view.current).pendingInterrupt;
      assert.deepEqual(
        [pending?.turnId, pending?.expectedRevision],
        ["turn_seed_1", "5"],
        "the Session's revision, not the turn's",
      );
      node.failNext("turn.interrupt", "outcome_unknown");
      yield* view.interrupt;
      yield* view.cancelInterrupt;
      assert.equal(
        (yield* view.current).pendingInterrupt?.commandId,
        pending?.commandId,
      );
      yield* view.interrupt;
      const state = yield* view.current;
      assert.deepEqual(state.notice, { action: "interrupt", kind: "accepted" });
      assert.equal(state.pendingInterrupt, undefined);
      assert.equal(state.turns[0]?.state, "interrupted");
      const calls = node.calls.length;
      yield* view.prepareInterrupt;
      assert.equal(
        (yield* view.current).pendingInterrupt,
        undefined,
        "no open turn",
      );
      yield* view.wait();
      yield* waited(view);
      assert.equal(node.calls.length, calls, "nothing open: no request");
      addTurn(node, 2, true);
      addTurn(node, 3, false);
      yield* view.refresh;
      const turn = node.turns.get("turn_seed_3");
      assert.ok(turn);
      node.turns.set(turn.id, {
        ...turn,
        responseText: "ok",
        state: "completed",
      });
      yield* view.wait();
      yield* waited(view);
      assert.equal((yield* view.current).notice?.kind, "settled");
    }),
  ));

void test("a failed read keeps the last view and reports the reason", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { node, view } = yield* setup();
      yield* view.refresh;
      node.failNext("session.show", "authorization_failed");
      yield* view.refresh;
      const state = yield* view.current;
      assert.equal(state.error, "denied");
      assert.equal(state.session?.id, "session_0_1");
      assert.equal(state.busy, undefined);
    }),
  ));

const APPROVAL = "approval_session_0_1";
/** The Desktop gate keeps the last 32 requests it showed (`MAX_REMEMBERED_PREVIEWS`). */
const GATE_MEMORY = 32;

/** A native bridge reason, as the Desktop transport reports it. */
const native = (reason: string) =>
  new MaiaClientError("cancelled", "Stopped.", { cause: { reason } });

const gateKey = (approval: {
  readonly approvalId: string;
  readonly requestDigest: string;
}) => `${approval.approvalId}\u0000${approval.requestDigest}`;

/**
 * The Desktop gate in front of a fake Node: it remembers the last
 * requests `approval.show` returned and refuses to send an answer to one it
 * forgot, as `node_bridge.rs` does. A scripted reason stops the next answer
 * at the sheet; nothing then reaches the Node.
 */
const gated = (node: FakeNode) => {
  const remembered: string[] = [];
  const stops: string[] = [];
  const answers: ApprovalRespondParameters[] = [];
  const client: typeof node.client = {
    ...node.client,
    respondToApproval: (request, options) => {
      answers.push(request);
      const stop = stops.shift();
      // "lost": the request never reached the Node, but the client cannot know.
      if (stop === "lost")
        return Promise.reject(
          new MaiaClientError("transport_failure", "Lost."),
        );
      if (stop !== undefined) return Promise.reject(native(stop));
      if (!remembered.includes(gateKey(request)))
        return Promise.reject(native("request_denied"));
      return node.client.respondToApproval(request, options);
    },
    showApproval: (request, options) =>
      node.client.showApproval(request, options).then((shown) => {
        remembered.push(gateKey(shown.approval));
        if (remembered.length > GATE_MEMORY) remembered.shift();
        return shown;
      }),
  };
  return {
    answers,
    client,
    /** Other Sessions' requests shown since, enough to push one out. */
    showOthers: (count: number) =>
      Effect.promise(() =>
        Promise.all(
          Array.from({ length: count }, (_, index) =>
            client.showApproval(
              { approvalId: `approval_session_other_${String(index)}` },
              { messageId: `show_${String(index)}` },
            ),
          ),
        ),
      ),
    stopNext: (reason: string) => {
      stops.push(reason);
    },
  };
};

const setupGated = () =>
  Effect.gen(function* () {
    const node = makeFakeNode({
      projectsPerWorkspace: 1,
      sessionsPerProject: 2,
      workspaces: 1,
    });
    const gate = gated(node);
    const view = yield* makeSessionView({
      client: gate.client,
      sessionId: "session_0_1",
      timeline: finalTextTimeline(gate.client),
    });
    return { gate, node, view };
  });

const approvalCalls = (node: FakeNode) =>
  node.calls.filter((call) => call.startsWith("approval."));

void test("a retry reads the request again and repeats the unknown answer's command", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { gate, node, view } = yield* setupGated();
      node.loseNext("approval.respond");
      yield* view.respondApproval(APPROVAL, "approve");
      const unknown = (yield* view.current).uncertainApproval;
      assert.ok(unknown);
      yield* view.respondApproval(APPROVAL, "approve");
      const answered = yield* view.current;
      assert.deepEqual(answered.notice, {
        action: "approve",
        kind: "accepted",
      });
      assert.equal(answered.uncertainApproval, undefined);
      assert.deepEqual(approvalCalls(node), [
        "approval.show",
        "approval.respond",
        "approval.show",
        "approval.respond",
      ]);
      assert.deepEqual(
        gate.answers.map((answer) => answer.commandId),
        [unknown.commandId, unknown.commandId],
      );
    }),
  ));

void test("an answer the Desktop gate forgot is shown again before the same command repeats", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { gate, node, view } = yield* setupGated();
      node.loseNext("approval.respond");
      yield* view.respondApproval(APPROVAL, "approve");
      const unknown = (yield* view.current).uncertainApproval;
      assert.ok(unknown);
      // Other Sessions' requests push this one out of the gate's memory.
      yield* gate.showOthers(GATE_MEMORY);
      yield* view.respondApproval(APPROVAL, "approve");
      const answered = yield* view.current;
      assert.deepEqual(answered.notice, {
        action: "approve",
        kind: "accepted",
      });
      assert.deepEqual(
        gate.answers.map((answer) => answer.commandId),
        [unknown.commandId, unknown.commandId],
      );
    }),
  ));

void test("a failure that sent nothing keeps the earlier unknown answer for the same retry", () =>
  Effect.runPromise(
    Effect.forEach(
      [
        ["confirmation_declined", "declined"],
        ["confirmation_unavailable", "sheet_busy"],
        ["deadline_before_dispatch", "offline"],
        ["request_denied", "denied"],
      ] as const,
      ([stop, reason]) =>
        Effect.gen(function* () {
          const { gate, node, view } = yield* setupGated();
          node.loseNext("approval.respond");
          yield* view.respondApproval(APPROVAL, "approve");
          const unknown = (yield* view.current).uncertainApproval;
          assert.ok(unknown);
          gate.stopNext(stop);
          yield* view.respondApproval(APPROVAL, "approve");
          const stopped = yield* view.current;
          assert.equal(
            stopped.notice?.kind === "failed" ? stopped.notice.reason : "",
            reason,
            stop,
          );
          assert.deepEqual(stopped.uncertainApproval, unknown, stop);
          yield* view.respondApproval(APPROVAL, "approve");
          assert.deepEqual(
            gate.answers.map((answer) => answer.commandId),
            [unknown.commandId, unknown.commandId, unknown.commandId],
            stop,
          );
          assert.equal((yield* view.current).uncertainApproval, undefined);
        }),
      { discard: true },
    ),
  ));

void test("a closed approval drops the unknown answer", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { node, view } = yield* setupGated();
      node.loseNext("approval.respond");
      yield* view.respondApproval(APPROVAL, "approve");
      assert.ok((yield* view.current).uncertainApproval);
      node.failNext("approval.respond", "approval_closed");
      yield* view.respondApproval(APPROVAL, "approve");
      const closed = yield* view.current;
      assert.equal(closed.uncertainApproval, undefined);
      assert.deepEqual(closed.notice, {
        action: "approve",
        code: "approval_closed",
        kind: "failed",
        reason: "refused",
      });
    }),
  ));

void test("a failed read sends nothing and keeps the unknown answer for the same retry", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { gate, node, view } = yield* setupGated();
      node.loseNext("approval.respond");
      yield* view.respondApproval(APPROVAL, "approve");
      const unknown = (yield* view.current).uncertainApproval;
      assert.ok(unknown);
      node.failNext("approval.show", "not_found");
      yield* view.respondApproval(APPROVAL, "approve");
      const unread = yield* view.current;
      assert.equal(
        unread.notice?.kind === "failed" ? unread.notice.reason : "",
        "refused",
      );
      assert.deepEqual(unread.uncertainApproval, unknown);
      assert.equal(gate.answers.length, 1);
      yield* view.respondApproval(APPROVAL, "approve");
      assert.deepEqual(
        gate.answers.map((answer) => answer.commandId),
        [unknown.commandId, unknown.commandId],
      );
    }),
  ));

void test("a changed request drops the unknown answer and binds a new command to the new digest", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 2,
        workspaces: 1,
      });
      const changed = `sha256:${"d".repeat(64)}`;
      const shows = { changed: false };
      const answers: ApprovalRespondParameters[] = [];
      const client: typeof node.client = {
        ...node.client,
        respondToApproval: (request, options) => {
          answers.push(request);
          return node.client.respondToApproval(request, options);
        },
        showApproval: (request, options) =>
          node.client.showApproval(request, options).then((shown) =>
            shows.changed
              ? {
                  ...shown,
                  approval: {
                    ...shown.approval,
                    requestDigest: changed,
                    status: "pending",
                  },
                }
              : shown,
          ),
      };
      const view = yield* makeSessionView({
        client,
        sessionId: "session_0_1",
        timeline: finalTextTimeline(client),
      });
      node.loseNext("approval.respond");
      yield* view.respondApproval(APPROVAL, "approve");
      assert.ok((yield* view.current).uncertainApproval);
      // The Node now shows a different, open request under the same ID.
      shows.changed = true;
      yield* view.respondApproval(APPROVAL, "approve");
      const [first, second] = answers;
      assert.ok(first !== undefined && second !== undefined);
      assert.notEqual(second.commandId, first.commandId);
      assert.equal(second.requestDigest, changed);
      // The fake Node refuses the new digest; the slot holds no old answer.
      const after = yield* view.current;
      assert.equal(after.uncertainApproval, undefined);
      assert.deepEqual(after.notice, {
        action: "approve",
        code: "approval_digest_mismatch",
        kind: "failed",
        reason: "refused",
      });
    }),
  ));

void test("an answer to a settled approval sends nothing and says it is settled", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { gate, node, view } = yield* setupGated();
      yield* view.respondApproval(APPROVAL, "deny");
      yield* view.respondApproval(APPROVAL, "approve");
      assert.deepEqual((yield* view.current).notice, {
        kind: "approval-settled",
        status: "denied",
      });
      assert.equal(gate.answers.length, 1);
      assert.deepEqual(approvalCalls(node), [
        "approval.show",
        "approval.respond",
        "approval.show",
      ]);
    }),
  ));

void test("one slot holds the newest unknown answer; another approval's answer leaves it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { node, view } = yield* setupGated();
      const other = "approval_session_0_0";
      node.loseNext("approval.respond");
      yield* view.respondApproval(APPROVAL, "approve");
      const first = (yield* view.current).uncertainApproval;
      assert.equal(first?.approvalId, APPROVAL);
      yield* view.respondApproval(other, "deny");
      assert.deepEqual((yield* view.current).uncertainApproval, first);
      node.loseNext("approval.respond");
      yield* view.respondApproval("approval_session_0_9", "approve");
      assert.equal(
        (yield* view.current).uncertainApproval?.approvalId,
        "approval_session_0_9",
      );
    }),
  ));

void test("Deny answers deny, and declining at the sheet sends nothing", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { gate, node, view } = yield* setupGated();
      gate.stopNext("confirmation_declined");
      yield* view.respondApproval(APPROVAL, "deny");
      const declined = yield* view.current;
      assert.deepEqual(declined.notice, {
        action: "deny",
        code: "confirmation_declined",
        kind: "failed",
        reason: "declined",
      });
      assert.equal(declined.uncertainApproval, undefined);
      assert.deepEqual(approvalCalls(node), ["approval.show"]);
      yield* view.respondApproval(APPROVAL, "deny");
      assert.deepEqual((yield* view.current).notice, {
        action: "deny",
        kind: "accepted",
      });
      assert.deepEqual(
        gate.answers.map((answer) => answer.decision),
        ["deny", "deny"],
      );
      const shown = yield* Effect.promise(() =>
        node.client.showApproval({ approvalId: APPROVAL }, { messageId: "x" }),
      );
      assert.equal(shown.approval.status, "denied");
    }),
  ));

void test("the notice says what the Node recorded, not which button was pressed", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 2,
        workspaces: 1,
      });
      // A Node that recorded a denial for this answer.
      const client: typeof node.client = {
        ...node.client,
        respondToApproval: (request, options) =>
          node.client.respondToApproval(
            { ...request, decision: "deny" },
            options,
          ),
      };
      const view = yield* makeSessionView({
        client,
        sessionId: "session_0_1",
        timeline: finalTextTimeline(client),
      });
      yield* view.respondApproval(APPROVAL, "approve");
      assert.deepEqual((yield* view.current).notice, {
        action: "deny",
        kind: "accepted",
      });
    }),
  ));

void test("every other status the Node records reads as settled", () =>
  Effect.runPromise(
    Effect.forEach(
      ["answered", "cancelled", "expired", "pending"] as const,
      (status) =>
        Effect.gen(function* () {
          const node = makeFakeNode({
            projectsPerWorkspace: 1,
            sessionsPerProject: 2,
            workspaces: 1,
          });
          const client: typeof node.client = {
            ...node.client,
            respondToApproval: (request, options) =>
              node.client
                .respondToApproval(request, options)
                .then((answer) => ({
                  ...answer,
                  approval: { ...answer.approval, status },
                })),
          };
          const view = yield* makeSessionView({
            client,
            sessionId: "session_0_1",
            timeline: finalTextTimeline(client),
          });
          yield* view.respondApproval(APPROVAL, "approve");
          assert.deepEqual((yield* view.current).notice, {
            kind: "approval-settled",
            status,
          });
        }),
      { discard: true },
    ),
  ));

void test("switching decisions under an unknown answer: an open request gets a new command", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { gate, view } = yield* setupGated();
      // Lost before the Node: the request stays open.
      gate.stopNext("lost");
      yield* view.respondApproval(APPROVAL, "approve");
      const unknown = (yield* view.current).uncertainApproval;
      assert.equal(unknown?.decision, "approve");
      yield* view.respondApproval(APPROVAL, "deny");
      const denied = yield* view.current;
      assert.deepEqual(denied.notice, { action: "deny", kind: "accepted" });
      assert.equal(denied.uncertainApproval, undefined);
      const [first, second] = gate.answers;
      assert.ok(first !== undefined && second !== undefined);
      assert.notEqual(second.commandId, first.commandId);
      assert.equal(second.decision, "deny");
    }),
  ));

void test("switching decisions after the unknown answer landed sends nothing; the same button replays it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { gate, node, view } = yield* setupGated();
      node.loseNext("approval.respond");
      yield* view.respondApproval(APPROVAL, "approve");
      const unknown = (yield* view.current).uncertainApproval;
      assert.ok(unknown);
      yield* view.respondApproval(APPROVAL, "deny");
      const settled = yield* view.current;
      assert.deepEqual(settled.notice, {
        kind: "approval-settled",
        status: "approved",
      });
      assert.deepEqual(settled.uncertainApproval, unknown);
      assert.equal(gate.answers.length, 1);
      yield* view.respondApproval(APPROVAL, "approve");
      const replayed = yield* view.current;
      assert.deepEqual(replayed.notice, {
        action: "approve",
        kind: "accepted",
      });
      assert.equal(replayed.uncertainApproval, undefined);
      assert.deepEqual(
        gate.answers.map((answer) => answer.commandId),
        [unknown.commandId, unknown.commandId],
      );
    }),
  ));

void test("a Node denial of the answer drops the unknown answer", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { node, view } = yield* setupGated();
      node.loseNext("approval.respond");
      yield* view.respondApproval(APPROVAL, "approve");
      assert.ok((yield* view.current).uncertainApproval);
      node.failNext("approval.respond", "authorization_failed");
      yield* view.respondApproval(APPROVAL, "approve");
      const denied = yield* view.current;
      assert.equal(
        denied.notice?.kind === "failed" ? denied.notice.reason : "",
        "denied",
      );
      assert.equal(denied.uncertainApproval, undefined);
    }),
  ));

void test("two answers at once run one after the other, never interleaved", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode({
        projectsPerWorkspace: 1,
        sessionsPerProject: 2,
        workspaces: 1,
      });
      const log: string[] = [];
      const traced =
        <T>(name: string, run: () => Promise<T>) =>
        (): Promise<T> => {
          log.push(`${name}:start`);
          return new Promise<void>((resolve) => {
            setImmediate(resolve);
          })
            .then(run)
            .then((value) => {
              log.push(`${name}:end`);
              return value;
            });
        };
      const client: typeof node.client = {
        ...node.client,
        respondToApproval: (request, options) =>
          traced("respond", () =>
            node.client.respondToApproval(request, options),
          )(),
        showApproval: (request, options) =>
          traced("show", () => node.client.showApproval(request, options))(),
      };
      const view = yield* makeSessionView({
        client,
        sessionId: "session_0_1",
        timeline: finalTextTimeline(client),
      });
      yield* Effect.all(
        [
          view.respondApproval(APPROVAL, "approve"),
          view.respondApproval(APPROVAL, "deny"),
        ],
        { concurrency: 2 },
      );
      assert.deepEqual(log, [
        "show:start",
        "show:end",
        "respond:start",
        "respond:end",
        "show:start",
        "show:end",
      ]);
      assert.deepEqual((yield* view.current).notice, {
        kind: "approval-settled",
        status: "approved",
      });
    }),
  ));
