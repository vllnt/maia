import assert from "node:assert/strict";
import test from "node:test";

import type { Turn } from "@maiaos/sdk";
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
        ["turn_seed_1", "2"],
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
