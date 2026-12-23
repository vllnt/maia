import { it } from "@effect/vitest";
import { Deferred, Duration, Effect, Exit, Fiber, Logger, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { ManagedProcessExit } from "../../runtime/process/resource/contract/index.js";

import {
  makePreviews,
  type PreviewEnding,
  type Previews,
  type PreviewServers,
  startPreview,
  stopEndedPreview,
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

type GateKey = "admit" | "close" | "probe" | "revoke" | "spawn";

/**
 * Dev servers, port probes and a browser host the test drives. Each spawn
 * gets its own ID in `alive` until its close ends, and an exit in `exits`
 * the test completes; a server listens on its Session's leased port once
 * spawned, unless its Session is in `silent`. A gate holds one step of one
 * Session once, and a step in `dying` dies for its Session once its gate
 * lets it on.
 */
type World = {
  readonly admitted: Map<string, number>;
  readonly alive: Set<number>;
  readonly dying: Map<GateKey, string>;
  readonly ended: PreviewEnding[];
  readonly exits: Map<number, Deferred.Deferred<ManagedProcessExit>>;
  readonly gates: Map<GateKey, { readonly gate: Gate; readonly key: string }>;
  readonly leases: Map<string, number>;
  readonly listening: Set<number>;
  mostAlive: number;
  readonly silent: Set<string>;
  spawns: number;
};

const gateOf = (world: World, step: GateKey, key: string): Gate | undefined => {
  const entry = world.gates.get(step);
  if (entry?.key !== key) return undefined;
  world.gates.delete(step);
  return entry.gate;
};

const spawn = (world: World, sessionId: string, port: number) =>
  Effect.gen(function* () {
    const exit = yield* Deferred.make<ManagedProcessExit>();
    world.spawns += 1;
    const id = world.spawns;
    world.alive.add(id);
    world.exits.set(id, exit);
    world.mostAlive = Math.max(world.mostAlive, world.alive.size);
    if (!world.silent.has(sessionId)) world.listening.add(port);
    return { exit, id };
  });

/** A process exit reports an absent signal as null. */
const NO_SIGNAL: null = JSON.parse("null");

/** The server of spawn `id` exits by itself and stops listening on `port`. */
const exitServer = (world: World, id: number, port: number) =>
  Effect.suspend(() => {
    world.listening.delete(port);
    const exit = world.exits.get(id);
    return exit === undefined
      ? Effect.void
      : Deferred.succeed(exit, { code: 0, signal: NO_SIGNAL, state: "exited" });
  });

const serversOf = (world: World): PreviewServers => ({
  start: (sessionId, port) =>
    pass(gateOf(world, "spawn", sessionId)).pipe(
      Effect.andThen(
        Effect.acquireRelease(spawn(world, sessionId, port), ({ id }) =>
          pass(gateOf(world, "close", sessionId)).pipe(
            Effect.andThen(
              Effect.sync(() => {
                world.alive.delete(id);
                world.listening.delete(port);
              }),
            ),
          ),
        ),
      ),
      Effect.map(({ exit }) => ({ exit: Deferred.await(exit) })),
    ),
});

/** Runs `step` of the host for `sessionId`, which dies when that step is in `dying` for it. */
const hostStep =
  (world: World, step: "admit" | "revoke", sessionId: string) =>
  (change: () => void) =>
    pass(gateOf(world, step, sessionId)).pipe(
      Effect.andThen(
        Effect.suspend(() =>
          world.dying.get(step) === sessionId
            ? Effect.die(new Error("The browser host broke."))
            : Effect.sync(change),
        ),
      ),
    );

const hostOf = (world: World): Previews["host"] => ({
  allowPreview: (sessionId, port) =>
    port === undefined
      ? hostStep(
          world,
          "revoke",
          sessionId,
        )(() => world.admitted.delete(sessionId))
      : hostStep(
          world,
          "admit",
          sessionId,
        )(() => world.admitted.set(sessionId, port)),
});

/** The previews in a scope of their own, which `shutdown` closes as the browser service's scope would. */
const makeFixture = Effect.gen(function* () {
  const world: World = {
    admitted: new Map(),
    alive: new Set(),
    dying: new Map(),
    ended: [],
    exits: new Map(),
    gates: new Map(),
    leases: new Map(PORTS),
    listening: new Set(),
    mostAlive: 0,
    silent: new Set(),
    spawns: 0,
  };
  const scope = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
  const previews = yield* makePreviews({
    host: hostOf(world),
    onEnded: (_sessionId, ended) =>
      Effect.sync(() => {
        world.ended.push(ended);
      }),
    previewServers: serversOf(world),
    probe: {
      free: () => Effect.succeed(true),
      listening: (port) =>
        pass(gateOf(world, "probe", String(port))).pipe(
          Effect.map(() => world.listening.has(port)),
        ),
    },
    readLeases: (sessionId) => [
      {
        lease: {
          leaseId: `lease_${sessionId}`,
          ports: [world.leases.get(sessionId) ?? 0],
        },
      },
    ],
  }).pipe(Scope.provide(scope));
  return { previews, scope, world };
});

type Fixture = Effect.Success<typeof makeFixture>;

/** The browser service's scope ends. */
const shutdown = ({ scope }: Fixture) => Scope.close(scope, Exit.void);

/** The count of finalizers `scope` holds. */
const finalizerCount = ({ state }: Scope.Scope) =>
  state._tag === "Open"
    ? (state.finalizers?.size ?? (state.finalizer === undefined ? 0 : 1))
    : 0;

const start = (previews: Previews, sessionId: string) =>
  startPreview(previews, sessionId, `lease_${sessionId}`);

const holdAt = (fixture: Fixture, step: GateKey, key: string) =>
  Effect.tap(makeGate, (gate) =>
    Effect.sync(() => fixture.world.gates.set(step, { gate, key })),
  );

/** Forks a start whose server never listens and waits until it spawned. */
const hungStart = ({ previews, world }: Fixture, sessionId: string) =>
  Effect.gen(function* () {
    world.silent.add(sessionId);
    const spawned = world.spawns + 1;
    const fiber = yield* Effect.forkChild(start(previews, sessionId));
    yield* Effect.yieldNow.pipe(
      Effect.repeat({ until: () => world.alive.has(spawned) }),
    );
    return fiber;
  });

/** The count of preview fibers the map still owns, replaced ones included. */
const ownedFibers = ({ fibers }: Previews) =>
  fibers.state._tag === "Open" ? fibers.state.fibers.size : 0;

/** Nothing runs or waits once every preview stopped. */
const expectNoPreview = ({ previews, world }: Fixture) => {
  expect(world.alive).toEqual(new Set());
  expect(world.admitted).toEqual(new Map());
  expect(ownedFibers(previews)).toBe(0);
  expect(previews.ports.size).toBe(0);
};

/** A stop while the start waits at `step` ends it before it spawns, without letting the step on. */
const stopBeforeSpawn = (step: "probe" | "spawn", key: string) =>
  Effect.gen(function* () {
    const fixture = yield* makeFixture;
    const gate = yield* holdAt(fixture, step, key);
    const fiber = yield* Effect.forkChild(start(fixture.previews, "session_b"));
    yield* Deferred.await(gate.entered);
    expect(yield* stopPreview(fixture.previews, "session_b")).toBe(true);
    expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true);
    yield* Deferred.succeed(gate.release, true);
    expect(fixture.world.spawns).toBe(0);
    expectNoPreview(fixture);
  }).pipe(Effect.scoped);

const isDone = <TValue, TError>(fiber: Fiber.Fiber<TValue, TError>) =>
  Effect.sync(() => fiber.pollUnsafe() !== undefined);

/** Lets other fibers run a bounded number of times, so a hang fails instead of stalling. */
const runOthers = Effect.yieldNow.pipe(Effect.repeat({ times: 20 }));

/** The messages every log line carries while `effect` runs, the preview fibers it forks included. */
const loggedWhile = <TValue, TError>(effect: Effect.Effect<TValue, TError>) => {
  const messages: unknown[] = [];
  const logger = Logger.make(({ message }) => {
    messages.push(...[message].flat());
  });
  return Effect.map(
    Effect.provide(effect, Logger.layer([logger])),
    (value) => ({ messages, value }),
  );
};

/** Lets other fibers run until `done` holds. */
const settle = (done: () => boolean) =>
  Effect.yieldNow.pipe(Effect.repeat({ until: done }));

describe("dev server previews", () => {
  it.effect("an interrupted start stops its server and leaves no start", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture;
      const fiber = yield* hungStart(fixture, "session_a");
      yield* Fiber.interrupt(fiber);
      expectNoPreview(fixture);
      const again = yield* hungStart(fixture, "session_a");
      yield* shutdown(fixture);
      yield* Fiber.await(again);
      expectNoPreview(fixture);
      expect(fixture.world.spawns).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "shutdown stops a starting server without waiting for its deadline",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        yield* start(fixture.previews, "session_a");
        const starting = yield* hungStart(fixture, "session_b");
        const stop = yield* Effect.forkChild(shutdown(fixture));
        yield* TestClock.adjust(Duration.seconds(1));
        expect(yield* isDone(stop)).toBe(true);
        expectNoPreview(fixture);
        expect(Exit.isFailure(yield* Fiber.await(starting))).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a start of one Session never waits for another Session's start",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const other = yield* hungStart(fixture, "session_c");
        const view = yield* start(fixture.previews, "session_b");
        expect(view.port).toBe(PORTS.get("session_b"));
        expect(yield* stopPreview(fixture.previews, "session_b")).toBe(true);
        yield* Fiber.interrupt(other);
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
  );

  describe("a stop before the server spawns ends the start, and none spawns", () => {
    it.effect("while it checks that the port is free", () =>
      stopBeforeSpawn("probe", String(PORTS.get("session_b"))),
    );

    it.effect("while the Node prepares the server", () =>
      stopBeforeSpawn("spawn", "session_b"),
    );
  });

  it.effect(
    "a stop while the start admits its port ends it and admits nothing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const gate = yield* holdAt(fixture, "admit", "session_a");
        const fiber = yield* Effect.forkChild(
          start(fixture.previews, "session_a"),
        );
        yield* Deferred.await(gate.entered);
        const stop = yield* Effect.forkChild(
          stopPreview(fixture.previews, "session_a"),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate.release, true);
        expect(yield* Fiber.join(stop)).toBe(true);
        expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true);
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "three starts while the first closes leave one server, which shutdown stops",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const first = yield* hungStart(fixture, "session_a");
        const gate = yield* holdAt(fixture, "close", "session_a");
        const second = yield* Effect.forkChild(
          start(fixture.previews, "session_a"),
        );
        yield* Deferred.await(gate.entered);
        const third = yield* Effect.forkChild(
          start(fixture.previews, "session_a"),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate.release, true);
        const starts = [first, second, third];
        yield* TestClock.adjust(Duration.seconds(1));
        expect(fixture.world.alive.size).toBe(1);
        yield* shutdown(fixture);
        expectNoPreview(fixture);
        const exits = yield* Effect.forEach(starts, Fiber.await);
        expect(exits.every(Exit.isFailure)).toBe(true);
        expect(fixture.world.mostAlive).toBe(1);
      }).pipe(Effect.scoped),
  );

  describe("while a server's close is under way", () => {
    const closing = Effect.gen(function* () {
      const fixture = yield* makeFixture;
      yield* start(fixture.previews, "session_a");
      const gate = yield* holdAt(fixture, "close", "session_a");
      const first = yield* Effect.forkChild(
        stopPreview(fixture.previews, "session_a"),
      );
      yield* Deferred.await(gate.entered);
      return { first, fixture, gate };
    });

    it.effect("a second stop answers false once the server stopped", () =>
      Effect.gen(function* () {
        const { first, fixture, gate } = yield* closing;
        const second = yield* Effect.forkChild(
          stopPreview(fixture.previews, "session_a"),
        );
        yield* Effect.yieldNow;
        expect(yield* isDone(second)).toBe(false);
        yield* Deferred.succeed(gate.release, true);
        expect(yield* Fiber.join(second)).toBe(false);
        expect(yield* Fiber.join(first)).toBe(true);
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
    );

    it.effect("shutdown returns once the server stopped", () =>
      Effect.gen(function* () {
        const { fixture, gate } = yield* closing;
        const stop = yield* Effect.forkChild(shutdown(fixture));
        yield* Effect.yieldNow;
        expect(yield* isDone(stop)).toBe(false);
        yield* Deferred.succeed(gate.release, true);
        yield* Fiber.join(stop);
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
    );

    it.effect("a new start waits for it, then takes the free port", () =>
      Effect.gen(function* () {
        const { fixture, gate } = yield* closing;
        const again = yield* Effect.forkChild(
          start(fixture.previews, "session_a"),
        );
        yield* Effect.yieldNow;
        expect(fixture.world.spawns).toBe(1);
        yield* Deferred.succeed(gate.release, true);
        const view = yield* Fiber.join(again);
        expect(view.port).toBe(PORTS.get("session_a"));
        expect(fixture.world.mostAlive).toBe(1);
        yield* stopPreview(fixture.previews, "session_a");
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
    );
  });

  it.effect(
    "a start after an interrupted one spawns once its server stopped",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const first = yield* hungStart(fixture, "session_a");
        const gate = yield* holdAt(fixture, "close", "session_a");
        const interrupt = yield* Effect.forkChild(Fiber.interrupt(first));
        yield* Deferred.await(gate.entered);
        fixture.world.silent.delete("session_a");
        const again = yield* Effect.forkChild(
          start(fixture.previews, "session_a"),
        );
        yield* Effect.yieldNow;
        expect(fixture.world.spawns).toBe(1);
        yield* Deferred.succeed(gate.release, true);
        yield* Fiber.join(interrupt);
        yield* Fiber.join(again);
        expect(fixture.world.mostAlive).toBe(1);
        yield* stopPreview(fixture.previews, "session_a");
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a server that exits while its start admits the port fails the start, leaves no port admitted and records nothing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        const port = PORTS.get("session_a") ?? 0;
        const gate = yield* holdAt(fixture, "admit", "session_a");
        const fiber = yield* Effect.forkChild(start(previews, "session_a"));
        yield* Deferred.await(gate.entered);
        yield* exitServer(world, 1, port);
        yield* runOthers;
        yield* Deferred.succeed(gate.release, true);
        const refused = yield* Effect.flip(Fiber.join(fiber));
        expect(refused.message).toContain("before its preview started");
        yield* runOthers;
        expectNoPreview(fixture);
        expect(world.ended).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a server that exits before it listens fails the start and records nothing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { world } = fixture;
        const fiber = yield* hungStart(fixture, "session_a");
        yield* exitServer(world, 1, PORTS.get("session_a") ?? 0);
        const refused = yield* Effect.flip(Fiber.join(fiber));
        expect(refused.message).toContain("before it listened");
        yield* runOthers;
        expectNoPreview(fixture);
        expect(world.ended).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "two Sessions starting on one port: the second fails and never admits the first's server",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        const port = PORTS.get("session_a") ?? 0;
        world.leases.set("session_b", port);
        const first = yield* hungStart(fixture, "session_a");
        world.silent.add("session_b");
        const second = yield* Effect.forkChild(start(previews, "session_b"));
        yield* settle(
          () => world.spawns > 1 || second.pollUnsafe() !== undefined,
        );
        world.listening.add(port);
        yield* TestClock.adjust(Duration.seconds(1));
        const refused = yield* Effect.flip(Fiber.join(second));
        expect(refused.code).toBe("browser_preview_failed");
        expect((yield* Fiber.join(first)).port).toBe(port);
        expect(world.admitted).toEqual(new Map([["session_a", port]]));
        expect(world.spawns).toBe(1);
        yield* stopPreview(previews, "session_a");
        world.silent.delete("session_b");
        expect((yield* start(previews, "session_b")).port).toBe(port);
        yield* stopPreview(previews, "session_b");
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a start during shutdown is refused and spawns nothing, so shutdown leaves no server",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        yield* start(previews, "session_a");
        const gate = yield* holdAt(fixture, "close", "session_a");
        const closing = yield* Effect.forkChild(shutdown(fixture));
        yield* Deferred.await(gate.entered);
        const late = yield* Effect.forEach(["session_a", "session_b"], (id) =>
          Effect.forkChild(start(previews, id)),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate.release, true);
        yield* Fiber.join(closing);
        const exits = yield* Effect.forEach(late, Fiber.await);
        expect(exits.every(Exit.isFailure)).toBe(true);
        expect(world.spawns).toBe(1);
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "an interrupt once the server listens ends the preview and leaves nothing admitted",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        const gate = yield* holdAt(fixture, "admit", "session_a");
        const fiber = yield* Effect.forkChild(start(previews, "session_a"));
        yield* Deferred.await(gate.entered);
        const interrupt = yield* Effect.forkChild(Fiber.interrupt(fiber));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate.release, true);
        yield* Fiber.join(interrupt);
        expectNoPreview(fixture);
        expect(yield* stopPreview(previews, "session_a")).toBe(false);
        expect(world.ended).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a host that breaks while a stop revokes the port stops the server, fails that stop and logs the break",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        yield* start(previews, "session_a");
        const gate = yield* holdAt(fixture, "revoke", "session_a");
        world.dying.set("revoke", "session_a");
        const first = yield* Effect.forkChild(
          stopPreview(previews, "session_a"),
        );
        yield* Deferred.await(gate.entered);
        const second = yield* Effect.forkChild(
          stopPreview(previews, "session_a"),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate.release, true);
        const broke = yield* Effect.flip(Fiber.join(first));
        expect(broke.code).toBe("browser_preview_failed");
        expect(yield* Fiber.join(second)).toBe(false);
        expect(world.alive).toEqual(new Set());
        expect(ownedFibers(previews)).toBe(0);
        expect(previews.ports.size).toBe(0);
      }).pipe(
        Effect.scoped,
        loggedWhile,
        Effect.map(({ messages }) => {
          expect(messages).toContain("maia.node.browser.preview_broke");
        }),
      ),
  );

  it.effect(
    "a stop during the Session's end answers false, and the end alone records the stop",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        yield* start(previews, "session_a");
        const gate = yield* holdAt(fixture, "close", "session_a");
        const ending = yield* Effect.forkChild(
          stopEndedPreview(previews, "session_a"),
        );
        yield* Deferred.await(gate.entered);
        const stop = yield* Effect.forkChild(
          stopPreview(previews, "session_a"),
        );
        yield* runOthers;
        yield* Deferred.succeed(gate.release, true);
        expect(yield* Fiber.join(stop)).toBe(false);
        yield* Fiber.join(ending);
        expectNoPreview(fixture);
        expect(world.ended).toEqual([
          { kind: "browser.preview.stopped", reason: "session_ended" },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a start with a lease the Session does not hold fails and keeps its running preview",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        const port = PORTS.get("session_a") ?? 0;
        yield* start(previews, "session_a");
        const refused = yield* Effect.flip(
          startPreview(previews, "session_a", "lease_other"),
        );
        expect(refused.code).toBe("resource_not_found");
        expect(world.alive).toEqual(new Set([1]));
        expect(world.admitted).toEqual(new Map([["session_a", port]]));
        expect(yield* stopPreview(previews, "session_a")).toBe(true);
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
  );

  describe("the Session's end", () => {
    it.effect("records a running preview it stopped", () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        yield* start(fixture.previews, "session_a");
        yield* stopEndedPreview(fixture.previews, "session_a");
        expectNoPreview(fixture);
        expect(fixture.world.ended).toEqual([
          { kind: "browser.preview.stopped", reason: "session_ended" },
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("records nothing for a start it ended", () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const fiber = yield* hungStart(fixture, "session_a");
        yield* stopEndedPreview(fixture.previews, "session_a");
        expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true);
        expectNoPreview(fixture);
        expect(fixture.world.ended).toEqual([]);
      }).pipe(Effect.scoped),
    );
  });

  it.effect("a stop after the server listens stops the running preview", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture;
      const view = yield* start(fixture.previews, "session_a");
      expect(view.port).toBe(PORTS.get("session_a"));
      expect(fixture.world.admitted.get("session_a")).toBe(view.port);
      expect(yield* stopPreview(fixture.previews, "session_a")).toBe(true);
      expectNoPreview(fixture);
      expect(yield* stopPreview(fixture.previews, "session_a")).toBe(false);
    }).pipe(Effect.scoped),
  );
});

describe("a preview's one owner, from its start until its server stopped", () => {
  it.effect(
    "shutdown refuses a start and holds a stop until every server stopped",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        yield* start(previews, "session_a");
        const gate = yield* holdAt(fixture, "close", "session_a");
        const closing = yield* Effect.forkChild(shutdown(fixture));
        yield* Deferred.await(gate.entered);
        const late = yield* Effect.forkChild(start(previews, "session_b"));
        const stop = yield* Effect.forkChild(
          stopPreview(previews, "session_a"),
        );
        yield* runOthers;
        expect(yield* isDone(stop)).toBe(false);
        yield* Deferred.succeed(gate.release, true);
        yield* Fiber.join(closing);
        yield* Fiber.join(stop);
        const refused = yield* Effect.flip(Fiber.join(late));
        expect(refused.message).toContain("starts no other");
        expect(world.spawns).toBe(1);
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "an interrupted start that replaced another start keeps a stop waiting until that server stopped",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        const first = yield* hungStart(fixture, "session_a");
        const gate = yield* holdAt(fixture, "close", "session_a");
        const again = yield* Effect.forkChild(start(previews, "session_a"));
        yield* Deferred.await(gate.entered);
        yield* Effect.forkChild(Fiber.interrupt(again));
        yield* runOthers;
        const stop = yield* Effect.forkChild(
          stopPreview(previews, "session_a"),
        );
        yield* runOthers;
        expect(yield* isDone(stop)).toBe(false);
        yield* Deferred.succeed(gate.release, true);
        yield* Fiber.join(stop);
        yield* Effect.forEach([first, again], Fiber.await);
        expect(world.spawns).toBe(1);
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a stop waiting on another stop's close can be interrupted, even once the server exited",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        yield* start(previews, "session_a");
        const gate = yield* holdAt(fixture, "close", "session_a");
        const first = yield* Effect.forkChild(
          stopPreview(previews, "session_a"),
        );
        yield* Deferred.await(gate.entered);
        yield* exitServer(world, 1, PORTS.get("session_a") ?? 0);
        yield* runOthers;
        const second = yield* Effect.forkChild(
          stopPreview(previews, "session_a"),
        );
        yield* runOthers;
        const interrupt = yield* Effect.forkChild(Fiber.interrupt(second));
        yield* runOthers;
        expect(yield* isDone(interrupt)).toBe(true);
        yield* Deferred.succeed(gate.release, true);
        expect(yield* Fiber.join(first)).toBe(true);
        expectNoPreview(fixture);
        expect(world.ended).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a host that breaks while a start admits its port leaves no server and nothing behind",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, scope, world } = fixture;
        world.dying.set("admit", "session_a");
        const before = finalizerCount(scope);
        const started = yield* Effect.exit(start(previews, "session_a"));
        expect(Exit.isFailure(started)).toBe(true);
        expect(finalizerCount(scope)).toBe(before);
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shutdown stops every server even when the host breaks revoking one",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        yield* start(previews, "session_a");
        yield* start(previews, "session_b");
        world.dying.set("revoke", "session_a");
        yield* Effect.exit(shutdown(fixture));
        expect(world.alive).toEqual(new Set());
        expect(world.admitted).toEqual(
          new Map([["session_a", PORTS.get("session_a")]]),
        );
        expect(previews.ports.size).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a stop of a start that waits for the Session's earlier preview returns once that server stopped",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        yield* start(previews, "session_a");
        const gate = yield* holdAt(fixture, "close", "session_a");
        const again = yield* Effect.forkChild(start(previews, "session_a"));
        yield* Deferred.await(gate.entered);
        const stop = yield* Effect.forkChild(
          stopPreview(previews, "session_a"),
        );
        yield* runOthers;
        expect(yield* isDone(stop)).toBe(false);
        yield* Deferred.succeed(gate.release, true);
        expect(yield* Fiber.join(stop)).toBe(true);
        expect(Exit.isFailure(yield* Fiber.await(again))).toBe(true);
        expect(world.spawns).toBe(1);
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a stop during shutdown waits for every server, even after another preview broke",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        world.dying.set("admit", "session_a");
        yield* Effect.exit(start(previews, "session_a"));
        yield* start(previews, "session_b");
        const gate = yield* holdAt(fixture, "close", "session_b");
        const closing = yield* Effect.forkChild(shutdown(fixture));
        yield* Deferred.await(gate.entered);
        const stop = yield* Effect.forkChild(
          stopPreview(previews, "session_b"),
        );
        yield* runOthers;
        expect(yield* isDone(stop)).toBe(false);
        yield* Deferred.succeed(gate.release, true);
        yield* Fiber.join(closing);
        yield* Fiber.join(stop);
        expectNoPreview(fixture);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a server exit and two Session ends record one ending between them",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture;
        const { previews, world } = fixture;
        yield* start(previews, "session_a");
        const gate = yield* holdAt(fixture, "close", "session_a");
        const first = yield* Effect.forkChild(
          stopEndedPreview(previews, "session_a"),
        );
        yield* Deferred.await(gate.entered);
        yield* exitServer(world, 1, PORTS.get("session_a") ?? 0);
        const second = yield* Effect.forkChild(
          stopEndedPreview(previews, "session_a"),
        );
        yield* runOthers;
        yield* Deferred.succeed(gate.release, true);
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        yield* runOthers;
        expectNoPreview(fixture);
        expect(world.ended).toEqual([
          { kind: "browser.preview.stopped", reason: "session_ended" },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("a start fails with its step's own error", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture;
      fixture.world.listening.add(PORTS.get("session_a") ?? 0);
      const refused = yield* Effect.flip(start(fixture.previews, "session_a"));
      expect(refused.message).toContain("already listens");
      expect(fixture.world.spawns).toBe(0);
      expect(ownedFibers(fixture.previews)).toBe(0);
    }).pipe(Effect.scoped),
  );
});
