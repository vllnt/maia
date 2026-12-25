import { it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { startTriggerWakes } from "../../trigger/index.js";
import { sessionPrincipalFixture } from "../testing/session-principal.js";

import { makeTriggerWake } from "./github-watch.js";
import {
  allPassed,
  type Fixture,
  idleSession,
  makeFakeCodeHost,
  nextPoll,
  OPERATOR,
  refusingAfterResume,
  stopSession,
  turnTexts,
  unqueued,
  watchOn,
  watchPull,
} from "./testing/github-watch-fixture.js";

describe("a watched pull request wakes its idle Session (PR-WATCH-WAKE)", () => {
  it.effect(
    "once when every check passes at the head and once when it merges, never again on a re-poll",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* idleSession(node);
        yield* watchPull(node.database, sessionId);
        const codeHost = makeFakeCodeHost();
        yield* watchOn(node, { codeHost, database: node.database });
        allPassed(codeHost);
        yield* nextPoll;
        yield* nextPoll;
        const afterChecks = turnTexts(node.raw, sessionId);
        expect(afterChecks).toHaveLength(1);
        expect(afterChecks[0]).toContain(
          "Every check passed at the head commit.",
        );
        codeHost.host.reading = { ...codeHost.host.reading, state: "merged" };
        yield* nextPoll;
        yield* nextPoll;
        const texts = turnTexts(node.raw, sessionId);
        expect(texts).toHaveLength(2);
        expect(texts[1]).toContain("The pull request was merged.");
        const { session } = yield* node.database.showSession(sessionId);
        expect(session.state).toBe("running");
        const status = yield* node.database.executeGithubRequest(OPERATOR, {
          method: "pr.status",
          parameters: { sessionId },
        });
        if (status.method !== "pr.status") return;
        expect(status.statuses[0]?.wakes).toEqual({ delivered: 2, skipped: 0 });
      }).pipe(Effect.scoped),
  );

  it.effect("wakes nothing more after a Node restart", () =>
    Effect.gen(function* () {
      const node = yield* sessionPrincipalFixture;
      const sessionId = yield* idleSession(node);
      yield* watchPull(node.database, sessionId);
      const codeHost = makeFakeCodeHost();
      allPassed(codeHost);
      yield* watchOn(node, { codeHost, database: node.database });
      expect(turnTexts(node.raw, sessionId)).toHaveLength(1);
      const restarted = yield* node.restart;
      yield* watchOn(node, { codeHost, database: restarted });
      yield* nextPoll;
      const { session } = yield* restarted.showSession(sessionId);
      const queue = yield* restarted.readTurnQueue(sessionId);
      expect(session.state).toBe("running");
      expect([queue.activeTurn, ...queue.queue].filter(Boolean)).toHaveLength(
        1,
      );
    }).pipe(Effect.scoped),
  );

  it.effect(
    "delivers once after a restart a wake the stopped Node had not sent",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* idleSession(node);
        yield* watchPull(node.database, sessionId);
        const codeHost = makeFakeCodeHost();
        allPassed(codeHost);
        yield* watchOn(node, {
          codeHost,
          database: node.database,
          wakeWith: unqueued,
        });
        expect(turnTexts(node.raw, sessionId)).toEqual([]);
        const restarted = yield* node.restart;
        yield* watchOn(node, { codeHost, database: restarted });
        yield* nextPoll;
        const queue = yield* restarted.readTurnQueue(sessionId);
        const turns = [queue.activeTurn, ...queue.queue].filter(Boolean);
        expect(turns).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "carries an allowed person's review and a conflict at the head in one turn",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* idleSession(node);
        yield* watchPull(node.database, sessionId, ["alice"]);
        const codeHost = makeFakeCodeHost();
        codeHost.host.reading = {
          ...codeHost.host.reading,
          mergeable: false,
          reviews: [
            {
              author: "alice",
              body: "Rebase first.",
              id: 41,
              state: "changes_requested",
              submittedAt: "2026-11-20T10:06:00.000Z",
            },
          ],
        };
        yield* watchOn(node, { codeHost, database: node.database });
        yield* nextPoll;
        const texts = turnTexts(node.raw, sessionId);
        expect(texts).toHaveLength(1);
        expect(texts[0]).toContain("conflicts with its base branch");
        expect(texts[0]).toContain('"alice" requested changes (review 41)');
      }).pipe(Effect.scoped),
  );

  it.effect(
    "delivers once a wake whose first send resumed the Session and queued nothing, after another stop",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* idleSession(node);
        yield* stopSession(node, sessionId, "command_stop_idle");
        yield* watchPull(node.database, sessionId);
        const codeHost = makeFakeCodeHost();
        allPassed(codeHost);
        yield* watchOn(node, {
          codeHost,
          database: node.database,
          wakeWith: refusingAfterResume,
        });
        expect(
          (yield* node.database.showSession(sessionId)).session.state,
        ).toBe("running");
        expect(turnTexts(node.raw, sessionId)).toEqual([]);
        yield* stopSession(node, sessionId, "command_stop");
        const restarted = yield* node.restart;
        yield* watchOn(node, { codeHost, database: restarted });
        yield* nextPoll;
        const queue = yield* restarted.readTurnQueue(sessionId);
        expect([queue.activeTurn, ...queue.queue].filter(Boolean)).toHaveLength(
          1,
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "sends the wake again when a stop ended its turn before it ran",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* idleSession(node);
        yield* watchPull(node.database, sessionId);
        const codeHost = makeFakeCodeHost();
        allPassed(codeHost);
        yield* watchOn(node, { codeHost, database: node.database });
        expect(turnTexts(node.raw, sessionId)).toHaveLength(1);
        yield* stopSession(node, sessionId, "command_stop");
        const ended = yield* node.database.readTurnQueue(sessionId);
        expect([ended.activeTurn, ...ended.queue].filter(Boolean)).toEqual([]);
        yield* nextPoll;
        yield* nextPoll;
        const texts = turnTexts(node.raw, sessionId);
        expect(texts).toHaveLength(2);
        expect(texts[1]).toBe(texts[0]);
        const queue = yield* node.database.readTurnQueue(sessionId);
        expect([queue.activeTurn, ...queue.queue].filter(Boolean)).toHaveLength(
          1,
        );
      }).pipe(Effect.scoped),
  );
});

/** The fires of one trigger, as its owner reads them. */
const firesOf = (node: Fixture, triggerId: string) =>
  node.database
    .executeTriggerRequest(
      OPERATOR,
      { method: "trigger.show", parameters: { triggerId } },
      "person",
    )
    .pipe(
      Effect.map((shown) =>
        shown.method === "trigger.show"
          ? shown.fires.map(({ outcome }) => outcome)
          : [],
      ),
    );

/**
 * An idle Session's time trigger, armed by a person or by the Session
 * itself, that fires after the operator stopped the Session, with the
 * Node's trigger wakes running through the real turn path.
 */
const firedOnStopped = (origin: "agent" | "person") =>
  Effect.gen(function* () {
    const node = yield* sessionPrincipalFixture;
    const sessionId = yield* idleSession(node);
    const now = yield* Clock.currentTimeMillis;
    const armed = yield* node.database.executeTriggerRequest(
      origin === "person" ? OPERATOR : `actor_${sessionId}`,
      {
        method: "trigger.create",
        parameters: {
          at: new Date(now + 60_000).toISOString(),
          commandId: "command_arm",
          sessionId,
          source: "time",
        },
      },
      origin,
    );
    if (armed.method !== "trigger.create")
      return yield* Effect.die("Expected a trigger.");
    yield* stopSession(node, sessionId, "command_stop");
    const turns = yield* node.turnsOn(node.database);
    yield* startTriggerWakes({
      send: makeTriggerWake(turns),
      store: node.database,
    });
    yield* TestClock.adjust("2 minutes");
    yield* node.database.runTriggerClock();
    yield* TestClock.adjust("5 seconds");
    yield* TestClock.adjust("5 seconds");
    return { node, sessionId, triggerId: armed.trigger.triggerId };
  });

const stateOf = (node: Fixture, sessionId: string) =>
  Effect.map(
    node.database.showSession(sessionId),
    ({ session }) => session.state,
  );

describe("a fired trigger wakes its Session (SESSION-TRIGGERS-B)", () => {
  it.effect(
    "a person's trigger resumes the stopped Session and queues one wake turn, once",
    () =>
      Effect.gen(function* () {
        const { node, sessionId, triggerId } = yield* firedOnStopped("person");
        const texts = turnTexts(node.raw, sessionId);
        expect(texts).toHaveLength(1);
        expect(texts[0]).toContain(`- ${triggerId}: time due`);
        expect(yield* stateOf(node, sessionId)).toBe("running");
        expect(yield* firesOf(node, triggerId)).toEqual(["delivered"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a Session's own trigger waits while a person's stop holds, then wakes it once after the person resumes it",
    () =>
      Effect.gen(function* () {
        const { node, sessionId, triggerId } = yield* firedOnStopped("agent");
        expect(yield* stateOf(node, sessionId)).toBe("stopped");
        expect(turnTexts(node.raw, sessionId)).toEqual([]);
        expect(yield* firesOf(node, triggerId)).toEqual(["pending"]);
        const { session } = yield* node.database.showSession(sessionId);
        yield* node.operator({
          method: "session.resume",
          parameters: {
            commandId: "command_resume",
            expectedRevision: session.revision,
            sessionId,
          },
        });
        yield* TestClock.adjust("5 seconds");
        yield* TestClock.adjust("5 seconds");
        const texts = turnTexts(node.raw, sessionId);
        expect(texts).toHaveLength(1);
        expect(texts[0]).toContain(`- ${triggerId}: time due`);
        expect(yield* firesOf(node, triggerId)).toEqual(["delivered"]);
      }).pipe(Effect.scoped),
  );
});
