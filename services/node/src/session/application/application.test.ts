import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Exit, Ref } from "effect";
import { expect } from "vitest";

import type { ExecutorRegistry } from "../../harness/conversation/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import {
  steerUnsupported,
  vendorExecutorRegistry,
} from "../../testing/executor-registry.js";
import { sessionGrantFixture } from "../../testing/session-grants.js";

import {
  reconcileSessionActivations,
  scheduleNewSessionActivation,
} from "./index.js";

const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("A launch never inspects a repository."),
  revalidate: () => Effect.void,
});

/** Executors that count launches: a revoked grant must leave the count alone. */
const countingExecutors = (launches: Ref.Ref<number>): ExecutorRegistry =>
  vendorExecutorRegistry({
    activateSession: () => Ref.update(launches, (count) => count + 1),
    interruptRunningTurn: () => Effect.die("No turn is live."),
    observeSessions: Effect.succeed([]),
    steerRunningTurn: steerUnsupported,
    stopSession: () => Effect.succeed(false),
    wakeSession: () => Effect.void,
  });

/**
 * Two accounts granted to one Project. The test revokes `revoked` while
 * `kept` still gives the Project access, so a Project-level check would pass.
 */
const fenceFixture = Effect.gen(function* () {
  const fixture = yield* sessionGrantFixture;
  const revoked = yield* fixture.connect("codex-revoked");
  const kept = yield* fixture.connect("codex-kept");
  const launches = yield* Ref.make(0);
  const services = {
    database: fixture.database,
    executors: countingExecutors(launches),
    inspector,
    runtime: { maiaVersion: "0.0.0-test", runtimeDirectory: fixture.root },
  };
  return { ...fixture, kept, launches, revoked, services };
});

/** A started Session on each account, so a revoke differs from a control. */
const startedPair = Effect.gen(function* () {
  const fixture = yield* fenceFixture;
  const onRevoked = (yield* fixture.create({ connectionId: fixture.revoked }))
    .session.id;
  const onKept = (yield* fixture.create({ connectionId: fixture.kept })).session
    .id;
  yield* fixture.start(onRevoked);
  yield* fixture.start(onKept);
  return { ...fixture, onKept, onRevoked };
});

const stateOf = (
  fixture: {
    readonly database: Effect.Success<typeof fenceFixture>["database"];
  },
  sessionId: string,
) =>
  fixture.database
    .showSession(sessionId)
    .pipe(Effect.map((shown) => shown.session.state));

const turnRevision = (
  fixture: Effect.Success<typeof startedPair>,
  sessionId: string,
) =>
  fixture.database
    .showSession(sessionId)
    .pipe(Effect.map((shown) => shown.session.revision));

it.effect("revoke then launch: a queued launch fails closed", () =>
  Effect.gen(function* () {
    const fixture = yield* startedPair;
    yield* fixture.grant(fixture.revoked, false);
    yield* scheduleNewSessionActivation(fixture.services, fixture.onRevoked);
    yield* scheduleNewSessionActivation(fixture.services, fixture.onKept);
    expect(yield* stateOf(fixture, fixture.onRevoked)).toBe("failed");
    expect(yield* stateOf(fixture, fixture.onKept)).toBe("starting");
    expect(yield* Ref.get(fixture.launches)).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect("revoke then recovery: a recovering Session does not resume", () =>
  Effect.gen(function* () {
    const fixture = yield* startedPair;
    const { database, launches, onKept, onRevoked, revoked, services } =
      fixture;
    yield* fixture.ready(onRevoked);
    yield* fixture.ready(onKept);
    const queued = yield* fixture.send(
      onRevoked,
      yield* turnRevision(fixture, onRevoked),
    );
    const control = yield* fixture.send(
      onKept,
      yield* turnRevision(fixture, onKept),
    );
    yield* fixture.grant(revoked, false);
    yield* reconcileSessionActivations(services);
    expect(yield* stateOf(fixture, onRevoked)).toBe("failed");
    expect(yield* stateOf(fixture, onKept)).toBe("recovering");
    expect((yield* database.showTurn(queued.turn.id)).turn).toMatchObject({
      failureReason: "turn_rejected",
      state: "failed",
    });
    expect((yield* database.showTurn(control.turn.id)).turn.state).toBe(
      "queued",
    );
    expect(yield* Ref.get(launches)).toBe(1);
  }).pipe(Effect.scoped),
);

const TURN_INTERRUPTION = "interrupt_turn_failure";

/** A second connection whose trigger aborts each turn failure, as a crash would. */
const interruptTurnFailures = (root: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const connection = new DatabaseSync(join(root, "maia.sqlite"));
      connection.exec(
        `CREATE TRIGGER ${TURN_INTERRUPTION} BEFORE UPDATE ON session_turns
         WHEN NEW.state = 'failed'
         BEGIN SELECT RAISE(ABORT, 'The turn write was interrupted.'); END`,
      );
      return connection;
    }),
    (connection) =>
      Effect.sync(() => {
        connection.close();
      }),
  );

it.effect(
  "revoke then an interrupted recovery: the failure and the rejection land together",
  () =>
    Effect.gen(function* () {
      const fixture = yield* startedPair;
      const { database, onRevoked, revoked, root, services } = fixture;
      yield* fixture.ready(onRevoked);
      const queued = yield* fixture.send(
        onRevoked,
        yield* turnRevision(fixture, onRevoked),
      );
      yield* fixture.grant(revoked, false);
      const connection = yield* interruptTurnFailures(root);
      const interrupted = yield* Effect.exit(
        reconcileSessionActivations(services),
      );
      expect(Exit.isFailure(interrupted)).toBe(true);
      expect(yield* stateOf(fixture, onRevoked)).not.toBe("failed");
      expect((yield* database.showTurn(queued.turn.id)).turn.state).toBe(
        "queued",
      );
      connection.exec(`DROP TRIGGER ${TURN_INTERRUPTION}`);
      yield* reconcileSessionActivations(services);
      expect(yield* stateOf(fixture, onRevoked)).toBe("failed");
      expect((yield* database.showTurn(queued.turn.id)).turn).toMatchObject({
        failureReason: "turn_rejected",
        state: "failed",
      });
    }).pipe(Effect.scoped),
);

it.effect("revoke then dispatch: queued turns stop, a running turn ends", () =>
  Effect.gen(function* () {
    const fixture = yield* startedPair;
    const { database, onKept, onRevoked, revoked } = fixture;
    yield* fixture.ready(onRevoked);
    yield* fixture.ready(onKept);
    const running = yield* fixture.send(
      onRevoked,
      yield* turnRevision(fixture, onRevoked),
    );
    yield* database.claimNextQueuedTurn(onRevoked);
    yield* database.markTurnRunning({
      runtimeTurnId: "runtime_turn_running",
      turnId: running.turn.id,
    });
    const queued = yield* fixture.send(
      onRevoked,
      yield* turnRevision(fixture, onRevoked),
    );
    const control = yield* fixture.send(
      onKept,
      yield* turnRevision(fixture, onKept),
    );
    yield* fixture.grant(revoked, false);
    yield* database.completeTurn({
      responseText: "Finished.",
      turnId: running.turn.id,
    });
    expect(yield* database.claimNextQueuedTurn(onRevoked)).toBeUndefined();
    expect((yield* database.showTurn(running.turn.id)).turn.state).toBe(
      "completed",
    );
    expect((yield* database.showTurn(queued.turn.id)).turn).toMatchObject({
      failureReason: "turn_rejected",
      state: "failed",
    });
    expect((yield* database.claimNextQueuedTurn(onKept))?.id).toBe(
      control.turn.id,
    );
  }).pipe(Effect.scoped),
);

it.effect("revoke then send: a new turn is refused", () =>
  Effect.gen(function* () {
    const fixture = yield* startedPair;
    yield* fixture.ready(fixture.onRevoked);
    yield* fixture.grant(fixture.revoked, false);
    const refusal = yield* Effect.flip(
      fixture.send(
        fixture.onRevoked,
        yield* turnRevision(fixture, fixture.onRevoked),
      ),
    );
    expect(refusal.code).toBe("configuration_invalid");
  }).pipe(Effect.scoped),
);
