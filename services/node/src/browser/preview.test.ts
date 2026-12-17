import { it } from "@effect/vitest";
import { Deferred, Duration, Effect, Exit, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  type Previews,
  type PreviewServers,
  startPreview,
  stopAllPreviews,
  stopPreview,
} from "./preview.js";

const PORTS: ReadonlyMap<string, number> = new Map([
  ["session_a", 4101],
  ["session_b", 4102],
  ["session_c", 4103],
]);

/** A gate a fake step waits at: `entered` once a step reaches it, `release` to let it on. */
type Gate = {
  readonly entered: Deferred.Deferred<true>;
  readonly release: Deferred.Deferred<true>;
};

const makeGate = Effect.all({
  entered: Deferred.make<true>(),
  release: Deferred.make<true>(),
});

const pass = (gate: Gate | undefined) =>
  gate === undefined
    ? Effect.void
    : Deferred.succeed(gate.entered, true).pipe(
        Effect.andThen(Deferred.await(gate.release)),
      );

/**
 * Dev servers, port probes and a browser host the test drives: a server
 * listens on its Session's port once spawned, unless its Session is in
 * `silent`, and each gate holds one step of one Session's start.
 */
type World = {
  readonly alive: Set<string>;
  readonly gates: {
    allow?: { readonly gate: Gate; readonly sessionId: string };
    probe?: { readonly gate: Gate; readonly port: number };
    spawn?: { readonly gate: Gate; readonly sessionId: string };
  };
  readonly listening: Set<number>;
  readonly silent: Set<string>;
  spawns: number;
};

const takeGate = <TKey extends keyof World["gates"]>(
  world: World,
  key: TKey,
  matches: (entry: NonNullable<World["gates"][TKey]>) => boolean,
): Gate | undefined => {
  const entry = world.gates[key];
  if (entry === undefined || !matches(entry)) return undefined;
  world.gates[key] = undefined;
  return entry.gate;
};

const serversOf = (world: World): PreviewServers => ({
  start: (sessionId, port) =>
    pass(
      takeGate(world, "spawn", (entry) => entry.sessionId === sessionId),
    ).pipe(
      Effect.andThen(
        Effect.acquireRelease(
          Effect.sync(() => {
            world.spawns += 1;
            world.alive.add(sessionId);
            if (!world.silent.has(sessionId)) world.listening.add(port);
          }),
          () =>
            Effect.sync(() => {
              world.alive.delete(sessionId);
              world.listening.delete(port);
            }),
        ),
      ),
      Effect.as({ exit: Effect.never }),
    ),
});

const makePreviews = Effect.gen(function* () {
  const world: World = {
    alive: new Set(),
    gates: {},
    listening: new Set(),
    silent: new Set(),
    spawns: 0,
  };
  const previews: Previews = {
    host: {
      allowPreview: (sessionId, port) =>
        port === undefined
          ? pass(
              takeGate(
                world,
                "allow",
                (entry) => entry.sessionId === sessionId,
              ),
            )
          : Effect.void,
    },
    lock: yield* Semaphore.make(1),
    onEnded: () => Effect.void,
    previewServers: serversOf(world),
    probe: {
      free: () => Effect.succeed(true),
      listening: (port) =>
        pass(takeGate(world, "probe", (entry) => entry.port === port)).pipe(
          Effect.map(() => world.listening.has(port)),
        ),
    },
    readLeases: (sessionId) => [
      {
        lease: {
          leaseId: `lease_${sessionId}`,
          ports: [PORTS.get(sessionId) ?? 0],
        },
      },
    ],
    running: new Map(),
    scope: yield* Effect.scope,
    starting: new Map(),
  };
  return { previews, world };
});

const start = (previews: Previews, sessionId: string) =>
  startPreview(previews, sessionId, `lease_${sessionId}`);

/** Forks a start whose server never listens and waits until it spawned. */
const hungStart = (
  { previews, world }: Effect.Success<typeof makePreviews>,
  sessionId: string,
) =>
  Effect.gen(function* () {
    world.silent.add(sessionId);
    const fiber = yield* Effect.forkChild(start(previews, sessionId));
    yield* Effect.yieldNow.pipe(
      Effect.repeat({ until: () => world.alive.has(sessionId) }),
    );
    return fiber;
  });

const stopsBeforeSpawn = (
  prepare: (
    fixture: Effect.Success<typeof makePreviews>,
    gate: Gate,
  ) => Effect.Effect<void>,
  spawnsBefore = 0,
) =>
  Effect.gen(function* () {
    const fixture = yield* makePreviews;
    const gate = yield* makeGate;
    yield* prepare(fixture, gate);
    const fiber = yield* Effect.forkChild(start(fixture.previews, "session_b"));
    yield* Deferred.await(gate.entered);
    const stop = yield* Effect.forkChild(
      stopPreview(fixture.previews, "session_b"),
    );
    yield* Effect.yieldNow;
    yield* Deferred.succeed(gate.release, true);
    expect(yield* Fiber.join(stop)).toBe(true);
    const exit = yield* Fiber.await(fiber);
    expect(Exit.isFailure(exit)).toBe(true);
    expect(fixture.world.spawns).toBe(spawnsBefore);
    expect(fixture.world.alive).toEqual(new Set());
    expect(fixture.previews.running.size).toBe(0);
    expect(fixture.previews.starting.size).toBe(0);
  }).pipe(Effect.scoped);

describe("dev server previews", () => {
  it.effect(
    "an interrupted start stops its server and leaves no start behind",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makePreviews;
        const fiber = yield* hungStart(fixture, "session_a");
        yield* Fiber.interrupt(fiber);
        expect(fixture.world.alive).toEqual(new Set());
        expect(fixture.previews.starting.size).toBe(0);

        const again = yield* hungStart(fixture, "session_a");
        yield* stopAllPreviews(fixture.previews);
        yield* Fiber.await(again);
        expect(fixture.world.alive).toEqual(new Set());
        expect(fixture.world.spawns).toBe(2);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shutdown stops a starting server without waiting for its deadline",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makePreviews;
        yield* start(fixture.previews, "session_a");
        const starting = yield* hungStart(fixture, "session_b");
        const done = yield* Deferred.make<true>();
        yield* Effect.forkChild(
          stopAllPreviews(fixture.previews).pipe(
            Effect.andThen(Deferred.succeed(done, true)),
          ),
        );
        yield* TestClock.adjust(Duration.seconds(1));
        expect(yield* Deferred.isDone(done)).toBe(true);
        expect(fixture.world.alive).toEqual(new Set());
        expect(fixture.previews.running.size).toBe(0);
        expect(Exit.isFailure(yield* Fiber.await(starting))).toBe(true);
      }).pipe(Effect.scoped),
  );

  describe("a stop before the server spawns ends the start, and none spawns", () => {
    it.effect("while it waits behind another Session's start", () =>
      Effect.gen(function* () {
        const fixture = yield* makePreviews;
        const other = yield* hungStart(fixture, "session_c");
        const fiber = yield* Effect.forkChild(
          start(fixture.previews, "session_b"),
        );
        yield* Effect.yieldNow;
        expect(yield* stopPreview(fixture.previews, "session_b")).toBe(true);
        const exit = yield* Fiber.await(fiber);
        expect(Exit.isFailure(exit)).toBe(true);
        expect(fixture.world.alive).toEqual(new Set(["session_c"]));
        yield* Fiber.interrupt(other);
      }).pipe(Effect.scoped),
    );

    it.effect("while it stops the Session's earlier preview", () =>
      stopsBeforeSpawn(
        (fixture, gate) =>
          start(fixture.previews, "session_b").pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                fixture.world.gates.allow = { gate, sessionId: "session_b" };
              }),
            ),
            Effect.asVoid,
            Effect.orDie,
          ),
        1,
      ),
    );

    it.effect("while it checks that the port is free", () =>
      stopsBeforeSpawn((fixture, gate) =>
        Effect.sync(() => {
          fixture.world.gates.probe = {
            gate,
            port: PORTS.get("session_b") ?? 0,
          };
        }),
      ),
    );

    it.effect("while the Node prepares the server", () =>
      stopsBeforeSpawn((fixture, gate) =>
        Effect.sync(() => {
          fixture.world.gates.spawn = { gate, sessionId: "session_b" };
        }),
      ),
    );
  });

  it.effect("a stop after the server listens stops the running preview", () =>
    Effect.gen(function* () {
      const fixture = yield* makePreviews;
      const view = yield* start(fixture.previews, "session_a");
      expect(view.port).toBe(PORTS.get("session_a"));
      expect(fixture.previews.starting.size).toBe(0);
      expect(yield* stopPreview(fixture.previews, "session_a")).toBe(true);
      expect(fixture.world.alive).toEqual(new Set());
      expect(yield* stopPreview(fixture.previews, "session_a")).toBe(false);
    }).pipe(Effect.scoped),
  );
});
