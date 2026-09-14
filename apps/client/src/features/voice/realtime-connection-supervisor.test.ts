import assert from "node:assert/strict";
import test from "node:test";

import { Deferred, Effect, Ref, type Scope } from "effect";

import { makeRealtimeConnectionSupervisor } from "./realtime-connection-supervisor.ts";

const inertCallback = (): void => {
  // This fixture owns no native media or socket.
};

// Effect gates control native SDK boundaries without timers or Promise mocks.
const makeFixture = Effect.gen(function* () {
  const pending = yield* Deferred.make<boolean, Error>();
  const started = yield* Deferred.make<boolean>();
  const firstSettled = yield* Deferred.make<boolean>();
  const replacementSettled = yield* Deferred.make<boolean>();
  const lateCleanup = yield* Deferred.make<boolean>();
  const disposed = yield* Deferred.make<boolean>();
  const errorReported = yield* Deferred.make<boolean>();
  const connects = yield* Ref.make(0);
  const disconnects = yield* Ref.make(0);
  const errors = yield* Ref.make(0);
  const terminalErrors = yield* Ref.make(0);
  const connected = yield* Ref.make(false);
  const supervisor = makeRealtimeConnectionSupervisor();
  yield* Effect.addFinalizer(() => Deferred.succeed(pending, true));

  const activation = {
    makeSession: () =>
      Effect.acquireRelease(
        Effect.succeed({
          connect: () =>
            Effect.runPromise(
              Effect.gen(function* () {
                const attempt = yield* Ref.updateAndGet(
                  connects,
                  (value) => value + 1,
                );
                yield* Deferred.succeed(started, true);
                if (attempt === 1) yield* Deferred.await(pending);
                yield* Ref.set(connected, true);
                yield* Deferred.succeed(
                  attempt === 1 ? firstSettled : replacementSettled,
                  true,
                );
              }),
            ),
          disconnect: () => {
            Effect.runSync(
              Effect.gen(function* () {
                yield* Ref.set(connected, false);
                const count = yield* Ref.updateAndGet(
                  disconnects,
                  (value) => value + 1,
                );
                if (count >= 2) yield* Deferred.succeed(lateCleanup, true);
              }),
            );
          },
          revoke: inertCallback,
        }),
        (session) =>
          Effect.sync(() => {
            session.disconnect();
          }).pipe(Effect.andThen(Deferred.succeed(disposed, true))),
      ),
    onError: () => {
      Effect.runSync(
        Effect.gen(function* () {
          yield* Ref.update(errors, (value) => value + 1);
          yield* Deferred.succeed(errorReported, true);
        }),
      );
    },
    onTerminalError: () => {
      Effect.runSync(Ref.update(terminalErrors, (value) => value + 1));
    },
  };

  return {
    activate: Effect.acquireRelease(
      Effect.sync(() => supervisor.activate(activation)),
      (close) => Effect.sync(close),
    ),
    connected,
    connects,
    disconnects,
    disposed,
    errorReported,
    errors,
    firstSettled,
    lateCleanup,
    pending,
    replacementSettled,
    started,
    supervisor,
    terminalErrors,
  };
});

type Fixture = Effect.Success<typeof makeFixture>;
const fixtureTest = (
  name: string,
  program: (fixture: Fixture) => Effect.Effect<void, Error, Scope.Scope>,
) => {
  void test(name, { timeout: 5000 }, (context) =>
    Effect.runPromise(
      makeFixture.pipe(Effect.flatMap(program), Effect.scoped),
      { signal: context.signal },
    ),
  );
};

fixtureTest(
  "late connection settlement is disconnected after teardown",
  (fixture) =>
    Effect.gen(function* () {
      const cleanup = yield* fixture.activate;
      yield* Deferred.await(fixture.started);
      cleanup();
      cleanup();
      assert.equal(yield* Ref.get(fixture.disconnects), 1);
      assert.equal(fixture.supervisor.getCurrent(), undefined);
      yield* Deferred.succeed(fixture.pending, true);
      yield* Deferred.await(fixture.lateCleanup);
      assert.equal(yield* Ref.get(fixture.disconnects), 2);
      assert.equal(yield* Ref.get(fixture.errors), 0);
    }),
);

fixtureTest(
  "active connection rejection reports one public error and releases its resource",
  (fixture) =>
    Effect.gen(function* () {
      const cleanup = yield* fixture.activate;
      yield* Deferred.await(fixture.started);
      yield* Deferred.fail(
        fixture.pending,
        new Error("private provider failure"),
      );
      yield* Deferred.await(fixture.errorReported);
      yield* Deferred.await(fixture.disposed);
      assert.equal(yield* Ref.get(fixture.errors), 1);
      assert.equal(yield* Ref.get(fixture.disconnects), 1);
      cleanup();
      assert.equal(yield* Ref.get(fixture.disconnects), 1);
    }),
);

fixtureTest(
  "cleanup/setup replay waits for old connect settlement and disposal",
  (fixture) =>
    Effect.gen(function* () {
      const cleanup = yield* fixture.activate;
      yield* Deferred.await(fixture.started);
      cleanup();
      yield* fixture.activate;
      yield* Effect.yieldNow;
      const startedWhilePending = yield* Ref.get(fixture.connects);
      yield* Deferred.succeed(fixture.pending, true);
      yield* Deferred.await(fixture.lateCleanup);
      yield* Deferred.await(fixture.replacementSettled);
      assert.equal(
        yield* Ref.get(fixture.connected),
        true,
        "late old disposal must not disconnect the replacement",
      );
      assert.equal(startedWhilePending, 1);
      assert.equal(yield* Ref.get(fixture.connects), 2);
      assert.equal(yield* Ref.get(fixture.errors), 0);
    }),
);

fixtureTest(
  "late rejected connect releases the permit without reporting a stale error",
  (fixture) =>
    Effect.gen(function* () {
      const cleanup = yield* fixture.activate;
      yield* Deferred.await(fixture.started);
      cleanup();
      yield* fixture.activate;
      yield* Effect.yieldNow;
      assert.equal(yield* Ref.get(fixture.connects), 1);
      yield* Deferred.fail(fixture.pending, new Error("late private failure"));
      yield* Deferred.await(fixture.replacementSettled);
      assert.equal(yield* Ref.get(fixture.connected), true);
      assert.equal(yield* Ref.get(fixture.disconnects), 2);
      assert.equal(yield* Ref.get(fixture.errors), 0);
    }),
);

fixtureTest(
  "cancelled queued replay neither connects nor disconnects the owner",
  (fixture) =>
    Effect.gen(function* () {
      const cleanup = yield* fixture.activate;
      yield* Deferred.await(fixture.started);
      const cancelQueued = yield* fixture.activate;
      yield* Effect.yieldNow;
      cancelQueued();
      cancelQueued();
      assert.equal(yield* Ref.get(fixture.disconnects), 0);
      cleanup();
      yield* fixture.activate;
      yield* Effect.yieldNow;
      assert.equal(yield* Ref.get(fixture.connects), 1);
      yield* Deferred.succeed(fixture.pending, true);
      yield* Deferred.await(fixture.replacementSettled);
      assert.equal(yield* Ref.get(fixture.connects), 2);
      assert.equal(yield* Ref.get(fixture.disconnects), 2);
      assert.equal(yield* Ref.get(fixture.connected), true);
    }),
);

fixtureTest(
  "separate mount supervisors do not block or disconnect one another",
  (fixture) =>
    Effect.gen(function* () {
      const cleanup = yield* fixture.activate;
      yield* Deferred.await(fixture.started);
      const other = yield* makeFixture;
      yield* other.activate;
      yield* Deferred.await(other.started);
      yield* Deferred.succeed(other.pending, true);
      yield* Deferred.await(other.firstSettled);
      cleanup();
      yield* Deferred.succeed(fixture.pending, true);
      yield* Deferred.await(fixture.lateCleanup);
      assert.equal(yield* Ref.get(other.connected), true);
      assert.equal(yield* Ref.get(other.disconnects), 0);
    }),
);

fixtureTest(
  "a settled connection holds its permit until scoped teardown",
  (fixture) =>
    Effect.gen(function* () {
      const cleanup = yield* fixture.activate;
      yield* Deferred.succeed(fixture.pending, true);
      yield* Deferred.await(fixture.firstSettled);
      yield* Effect.yieldNow;
      yield* fixture.activate;
      yield* Effect.yieldNow;
      assert.equal(yield* Ref.get(fixture.connects), 1);
      cleanup();
      yield* Deferred.await(fixture.replacementSettled);
      assert.equal(yield* Ref.get(fixture.disconnects), 1);
      assert.equal(yield* Ref.get(fixture.connected), true);
    }),
);

void test(
  "SDK errors retain immutable activation identity across permit transfer",
  { timeout: 5000 },
  (context) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const supervisor = makeRealtimeConnectionSupervisor();
        const aFailure = yield* Deferred.make<boolean>();
        const bFailure = yield* Deferred.make<boolean>();
        const aStarted = yield* Deferred.make<boolean>();
        const bStarted = yield* Deferred.make<boolean>();
        const bSettled = yield* Deferred.make<boolean>();
        const sessions = yield* Ref.make<readonly object[]>([]);
        const publicErrors = yield* Ref.make<readonly string[]>([]);
        const terminalErrors = yield* Ref.make<readonly string[]>([]);

        const activate = (fixture: {
          readonly failure: Deferred.Deferred<boolean>;
          readonly label: "A" | "B";
          readonly settled?: Deferred.Deferred<boolean>;
          readonly started: Deferred.Deferred<boolean>;
        }) =>
          supervisor.activate({
            makeSession: ({ onSdkError }) =>
              Effect.acquireRelease(
                Effect.gen(function* () {
                  const session = {
                    connect: () =>
                      Effect.runPromise(
                        Effect.gen(function* () {
                          yield* Deferred.succeed(fixture.started, true);
                          yield* Deferred.await(fixture.failure);
                          onSdkError();
                          if (fixture.settled !== undefined)
                            yield* Deferred.succeed(fixture.settled, true);
                        }),
                      ),
                    disconnect: inertCallback,
                    revoke: inertCallback,
                  };
                  yield* Ref.update(sessions, (entries) => [
                    ...entries,
                    session,
                  ]);
                  return session;
                }),
                () => Effect.void,
              ),
            onError: () => {
              Effect.runSync(
                Ref.update(publicErrors, (entries) => [
                  ...entries,
                  fixture.label,
                ]),
              );
            },
            onTerminalError: () => {
              Effect.runSync(
                Ref.update(terminalErrors, (entries) => [
                  ...entries,
                  fixture.label,
                ]),
              );
            },
          });

        const cleanupA = activate({
          failure: aFailure,
          label: "A",
          started: aStarted,
        });
        yield* Effect.addFinalizer(() => Effect.sync(cleanupA));
        yield* Deferred.await(aStarted);
        cleanupA();

        const cleanupB = activate({
          failure: bFailure,
          label: "B",
          settled: bSettled,
          started: bStarted,
        });
        yield* Effect.addFinalizer(() => Effect.sync(cleanupB));
        yield* Effect.yieldNow;

        yield* Deferred.succeed(aFailure, true);
        yield* Deferred.await(bStarted);
        assert.deepEqual(yield* Ref.get(publicErrors), []);
        assert.deepEqual(yield* Ref.get(terminalErrors), []);

        const created = yield* Ref.get(sessions);
        assert.equal(created.length, 2);
        assert.notEqual(created[0], created[1]);
        assert.equal(supervisor.getCurrent(), created[1]);

        yield* Deferred.succeed(bFailure, true);
        yield* Deferred.await(bSettled);
        assert.deepEqual(yield* Ref.get(publicErrors), ["B"]);
        assert.deepEqual(yield* Ref.get(terminalErrors), ["B"]);
      }).pipe(Effect.scoped),
      { signal: context.signal },
    ),
);

void test(
  "replacement waits until revoked owner cleanup completes",
  { timeout: 5000 },
  (context) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const supervisor = makeRealtimeConnectionSupervisor();
        const cleanupStarted = yield* Deferred.make<boolean>();
        const allowCleanup = yield* Deferred.make<boolean>();
        const replacementStarted = yield* Deferred.make<boolean>();
        const firstSession = {
          connect() {
            // SDK connect is a prototype method that requires its receiver.
            assert.equal(this, firstSession);
            return Effect.runPromise(Effect.void);
          },
          disconnect: inertCallback,
          revoke: inertCallback,
        };
        const cleanupFirst = supervisor.activate({
          makeSession: () =>
            Effect.acquireRelease(Effect.succeed(firstSession), () =>
              Deferred.succeed(cleanupStarted, true).pipe(
                Effect.andThen(Deferred.await(allowCleanup)),
              ),
            ),
          onError: inertCallback,
          onTerminalError: inertCallback,
        });
        yield* Effect.addFinalizer(() => Effect.sync(cleanupFirst));
        yield* Effect.yieldNow;
        assert.equal(supervisor.getCurrent(), firstSession);
        cleanupFirst();
        yield* Deferred.await(cleanupStarted);

        const cleanupReplacement = supervisor.activate({
          makeSession: () =>
            Effect.acquireRelease(
              Deferred.succeed(replacementStarted, true).pipe(
                Effect.as({
                  connect: () => Effect.runPromise(Effect.void),
                  disconnect: inertCallback,
                  revoke: inertCallback,
                }),
              ),
              () => Effect.void,
            ),
          onError: inertCallback,
          onTerminalError: inertCallback,
        });
        yield* Effect.addFinalizer(() => Effect.sync(cleanupReplacement));
        yield* Effect.yieldNow;
        assert.equal(
          yield* Deferred.isDone(replacementStarted),
          false,
          "permit must include finalizer settlement",
        );
        yield* Deferred.succeed(allowCleanup, true);
        yield* Deferred.await(replacementStarted);
      }).pipe(Effect.scoped),
      { signal: context.signal },
    ),
);
