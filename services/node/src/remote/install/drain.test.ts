import { it } from "@effect/vitest";
import { Duration, Effect, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { RemoteCommand } from "../command/index.js";
import type { ServiceDefinition } from "../host/index.js";

import {
  type BusyRestart,
  DEFAULT_DRAIN,
  type DrainClient,
  drainNode,
  drainToIdle,
  IDLE_POLL,
  NodeDrain,
  type OpenClient,
  reconnecting,
  withIdleWait,
} from "./drain.js";

const CONFIRMATION = {
  inputDigest: `sha256:${"a".repeat(64)}`,
  proof: "p".repeat(43),
} as const;
const FAST = {
  idleWait: Duration.zero,
  poll: Duration.millis(1),
  wait: Duration.millis(500),
};
const IDLE_WAIT = Duration.minutes(10);
const WITH_IDLE_WAIT = { ...DEFAULT_DRAIN, idleWait: IDLE_WAIT };
const SERVICE: ServiceDefinition = {
  entryPath: "/srv/maia/current/bin/maia-node.mjs",
  environment: [],
  execStart: ["/srv/maia/current/bin/maia-node.mjs"],
  helperUnitName: "maia-helpers.service",
  helperUnitPath: "/srv/maia/maia-helpers.service",
  launcherPath: "/srv/maia/launch.sh",
  unitName: "maia-node.service",
  unitPath: "/srv/maia/maia-node.service",
  workingDirectory: "/srv/maia",
};
const NO_COMMAND = Layer.succeed(RemoteCommand, {
  run: () => Effect.die("no command in this test"),
  spawn: () => Effect.die("no process in this test"),
  target: "test-host",
});

const ok = <TValue>(value: TValue) => Effect.succeed(value);

type Fake = {
  readonly calls: string[];
  /** One connection, shared by every call; once it drops it stays dropped. */
  readonly client: DrainClient;
  /** Every confirmation the Node received, as sent. */
  readonly confirmations: string[];
  /** The holds the Node still keeps. */
  readonly held: () => readonly string[];
  /** A fresh connection for each call. */
  readonly open: OpenClient;
};

type Faults = {
  /** The first place confirm commits, then the connection drops. */
  readonly dropConnection?: boolean;
  /** Every place confirm commits, then never answers. */
  readonly hangPlace?: boolean;
  /** The first lookups of the active holds fail. */
  readonly listFailures?: number;
  /** Every confirm commits and no response ever arrives. */
  readonly lostEveryResponse?: boolean;
  /** The first confirm of each kind commits, then the Node drops its response. */
  readonly lostFirstResponse?: boolean;
  /** Every place confirm commits and its answer never arrives. */
  readonly lostPlace?: boolean;
  readonly refuseTargets?: number;
  /** Running Sessions and their turns. */
  readonly running?: readonly {
    readonly active: boolean;
    readonly queued: number;
  }[];
  readonly stuckRelease?: boolean;
};

/**
 * A Node with `projects` Projects whose transitional Session count follows
 * `busyPolls`. It keeps the holds it commits, so a lookup finds them. Every
 * effect changes state when it runs, so a retry runs the change again.
 */
const fakeNode = (
  projects: number,
  busyPolls: readonly number[],
  faults: Faults = {},
): Fake => {
  const calls: string[] = [];
  const confirmations: string[] = [];
  const polls = [...busyPolls];
  const active = new Set<string>();
  const confirms = new Map<string, number>();
  let listCalls = 0;
  const holds = new Map<string, string>();
  const holdFor = (commandId: string) =>
    holds.get(commandId) ?? `hold_${String(holds.size + 1)}`;
  const lost = (kind: string) => {
    const count = (confirms.get(kind) ?? 0) + 1;
    confirms.set(kind, count);
    return (
      faults.lostEveryResponse === true ||
      (faults.lostFirstResponse === true && count === 1)
    );
  };
  const connect = (): DrainClient => {
    let dropped = false;
    const live = <TValue>(run: () => TValue): Effect.Effect<TValue, Error> =>
      Effect.suspend(() =>
        dropped ? Effect.fail(new Error("connection closed")) : ok(run()),
      );
    return {
      confirmHoldPlace: (parameters) =>
        Effect.suspend(() => {
          calls.push(`place:${String(parameters.targets.length)}`);
          if (dropped) return Effect.fail(new Error("connection closed"));
          confirmations.push(JSON.stringify(parameters));
          if (parameters.targets.length === faults.refuseTargets)
            return Effect.fail(new Error("refused"));
          const id = holdFor(parameters.commandId);
          holds.set(parameters.commandId, id);
          active.add(id);
          if (faults.dropConnection === true && confirms.size === 0) {
            confirms.set("place", 1);
            dropped = true;
            return Effect.fail(new Error("connection closed"));
          }
          if (faults.hangPlace === true) return Effect.never;
          if (faults.lostPlace === true)
            return Effect.fail(new Error("response lost"));
          return lost("place")
            ? Effect.fail(new Error("response lost"))
            : ok({ hold: { id, revision: "1" } });
        }),
      confirmHoldRelease: (parameters) =>
        Effect.suspend(() => {
          calls.push(`release:${parameters.holdId}`);
          if (dropped) return Effect.fail(new Error("connection closed"));
          confirmations.push(JSON.stringify(parameters));
          if (faults.stuckRelease === true)
            return Effect.fail(new Error("unreachable"));
          active.delete(parameters.holdId);
          return lost("release")
            ? Effect.fail(new Error("response lost"))
            : ok({});
        }),
      listHolds: () =>
        Effect.suspend(() => {
          listCalls += 1;
          return listCalls <= (faults.listFailures ?? 0)
            ? Effect.fail(new Error("lookup failed"))
            : live(() => ({ items: [...active].map((id) => ({ id })) }));
        }),
      listProjects: () =>
        live(() => ({
          items: Array.from({ length: projects }, (_, index) => ({
            id: `p${String(index)}`,
          })),
        })),
      listSessions: (parameters) =>
        live(() => {
          if (parameters.states.includes("running")) {
            return {
              items: (faults.running ?? []).map((_turns, index) => ({
                id: `r${String(index)}`,
              })),
            };
          }
          const count =
            polls.length > 1 ? (polls.shift() ?? 0) : (polls[0] ?? 0);
          calls.push(`busy:${String(count)}`);
          return {
            items: Array.from({ length: count }, (_, index) => ({
              id: `s${String(index)}`,
            })),
          };
        }),
      listTurnQueue: ({ sessionId }) =>
        live(() => {
          const turns = (faults.running ?? [])[Number(sessionId.slice(1))];
          return {
            ...(turns?.active === true ? { activeTurn: { id: "turn_1" } } : {}),
            queue: Array.from({ length: turns?.queued ?? 0 }, () => ({})),
          };
        }),
      previewHoldPlace: (parameters) =>
        live(() => ({
          ...CONFIRMATION,
          holdId: holdFor(parameters.commandId),
        })),
      previewHoldRelease: () => live(() => CONFIRMATION),
    };
  };
  const shared = connect();
  return {
    calls,
    client: shared,
    confirmations,
    held: () => [...active],
    open: (use) => use(connect()),
  };
};

describe("draining a Node before an update", () => {
  it.effect(
    "holds every Project, waits until nothing is busy, then releases",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(3, [0, 2, 1, 0]);
        const drain = yield* Effect.forkChild(
          drainToIdle(node.client, "ab-12", DEFAULT_DRAIN),
        );
        yield* TestClock.adjust(DEFAULT_DRAIN.poll);
        yield* TestClock.adjust(DEFAULT_DRAIN.poll);
        yield* Fiber.join(drain);
        expect(node.calls).toEqual([
          "busy:0",
          "place:3",
          "busy:2",
          "busy:1",
          "busy:0",
          "release:hold_1",
        ]);
      }),
  );

  it("splits more Projects than one hold takes and releases each hold", async () => {
    const node = fakeNode(130, [0]);
    await Effect.runPromise(drainToIdle(node.client, "n", FAST));
    expect(node.calls.filter((call) => call.startsWith("place"))).toEqual([
      "place:64",
      "place:64",
      "place:2",
    ]);
    expect(
      node.calls.filter((call) => call.startsWith("release")).sort(),
    ).toEqual(["release:hold_1", "release:hold_2", "release:hold_3"]);
  });

  it.effect(
    "defers at the first busy check, with no hold, when there is no idle wait",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(3, [2]);
        const error = yield* Effect.flip(
          drainToIdle(node.client, "n", DEFAULT_DRAIN),
        );
        expect(error.code).toBe("busy");
        expect(error.message).toContain("2 Sessions are active");
        expect(node.calls).toEqual(["busy:2"]);
        expect(node.held()).toEqual([]);
      }),
  );

  it.effect(
    "waits with no hold for the Node to go idle, then drains as usual",
    () =>
      Effect.gen(function* () {
        const checks =
          Duration.toMillis(Duration.minutes(3)) / Duration.toMillis(IDLE_POLL);
        const node = fakeNode(3, [
          ...Array.from({ length: checks }, () => 1),
          0,
        ]);
        const drain = yield* Effect.forkChild(
          drainToIdle(node.client, "ab-12", WITH_IDLE_WAIT),
        );
        yield* TestClock.adjust(Duration.minutes(2));
        expect(node.calls.length).toBeGreaterThan(0);
        expect(node.calls.some((call) => call.startsWith("place"))).toBe(false);
        yield* TestClock.adjust(Duration.minutes(1));
        yield* Fiber.join(drain);
        expect(node.calls).toEqual([
          ...Array.from({ length: checks }, () => "busy:1"),
          "busy:0",
          "place:3",
          "busy:0",
          "release:hold_1",
        ]);
        expect(node.held()).toEqual([]);
      }),
  );

  it.effect(
    "defers when the Node stays busy for the whole idle wait, and not before",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(3, [1]);
        const done = yield* Ref.make(false);
        const drain = yield* Effect.forkChild(
          Effect.flip(drainToIdle(node.client, "n", WITH_IDLE_WAIT)).pipe(
            Effect.tap(() => Ref.set(done, true)),
          ),
        );
        yield* TestClock.adjust(Duration.toMillis(IDLE_WAIT) - 1000);
        expect(yield* Ref.get(done)).toBe(false);
        yield* TestClock.adjust(Duration.seconds(1));
        const error = yield* Fiber.join(drain);
        expect(error.code).toBe("busy");
        expect(error.message).toContain(Duration.format(IDLE_WAIT));
        expect(error.remedy).toContain("No hold was placed");
        expect(node.calls.every((call) => call === "busy:1")).toBe(true);
        expect(node.held()).toEqual([]);
      }),
  );

  it.effect(
    "keeps the settle wait after the holds, whatever the idle wait was",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(1, [1, 0, 1]);
        const drain = yield* Effect.forkChild(
          Effect.flip(drainToIdle(node.client, "n", WITH_IDLE_WAIT)),
        );
        yield* TestClock.adjust(IDLE_POLL);
        yield* TestClock.adjust(DEFAULT_DRAIN.wait);
        const error = yield* Fiber.join(drain);
        expect(error.code).toBe("busy");
        expect(error.message).toContain("did not finish their work");
        expect(error.message).toContain(Duration.format(DEFAULT_DRAIN.wait));
        expect(node.calls.slice(0, 3)).toEqual(["busy:1", "busy:0", "place:1"]);
        expect(node.calls.at(-1)).toBe("release:hold_1");
        expect(node.held()).toEqual([]);
      }),
  );

  it.effect(
    "hands its idle wait to every drain inside withIdleWait and to none outside it",
    () =>
      Effect.gen(function* () {
        const waits = yield* Ref.make<readonly (number | undefined)[]>([]);
        const recorder: typeof drainNode = (_service, _nonce, idleWait) =>
          Ref.update(waits, (seen) => [
            ...seen,
            idleWait === undefined ? undefined : Duration.toMillis(idleWait),
          ]);
        const install = Effect.service(NodeDrain).pipe(
          Effect.flatMap((drain) => drain(SERVICE, "n")),
        );
        yield* install.pipe(
          withIdleWait(IDLE_WAIT),
          Effect.andThen(install),
          Effect.provideService(NodeDrain, recorder),
          Effect.provide(NO_COMMAND),
        );
        expect(yield* Ref.get(waits)).toEqual([
          Duration.toMillis(IDLE_WAIT),
          undefined,
        ]);
      }),
  );

  it.effect(
    "gives up as busy when a Session starts after the check, and still releases",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(1, [0, 1]);
        const drain = yield* Effect.forkChild(
          Effect.flip(drainToIdle(node.client, "n", DEFAULT_DRAIN)),
        );
        yield* TestClock.adjust(DEFAULT_DRAIN.wait);
        const error = yield* Fiber.join(drain);
        expect(error.code).toBe("busy");
        expect(node.calls.at(-1)).toBe("release:hold_1");
        expect(node.held()).toEqual([]);
      }),
  );

  it("releases a hold the Node committed when the drain is interrupted before the answer", async () => {
    const node = fakeNode(1, [0], { hangPlace: true });
    await Effect.runPromise(
      drainToIdle(node.client, "n", FAST).pipe(
        Effect.timeout(Duration.millis(50)),
        Effect.exit,
      ),
    );
    expect(node.calls).toContain("place:1");
    expect(node.held()).toEqual([]);
  });

  it("releases a hold whose answer was lost when the lookup also failed", async () => {
    const node = fakeNode(1, [0], { listFailures: 1, lostPlace: true });
    const error = await Effect.runPromise(
      Effect.flip(drainToIdle(node.client, "n", FAST)),
    );
    expect(error.message).toContain("did not confirm");
    expect(node.held()).toEqual([]);
  });

  it("releases the holds it placed when a later hold is refused", async () => {
    const node = fakeNode(70, [0], { refuseTargets: 6 });
    const error = await Effect.runPromise(
      Effect.flip(drainToIdle(node.client, "n", FAST)),
    );
    expect(error.message).toContain("did not confirm");
    // Its preview named the refused hold, so cleanup tries it too and nothing stays held.
    expect(node.calls.filter((call) => call.startsWith("release"))).toEqual([
      "release:hold_1",
      "release:hold_2",
    ]);
    expect(node.held()).toEqual([]);
    expect(node.calls.filter((call) => call === "place:6")).toHaveLength(3);
  });

  it("names the hold it could not release", async () => {
    const node = fakeNode(1, [0], { stuckRelease: true });
    const error = await Effect.runPromise(
      Effect.flip(drainToIdle(node.client, "n", FAST)),
    );
    expect(error.message).toContain("hold_1");
    expect(
      node.calls.filter((call) => call.startsWith("release")),
    ).toHaveLength(3);
  });

  it("drains at once when a started Session sits between turns", async () => {
    const node = fakeNode(1, [0], { running: [{ active: false, queued: 0 }] });
    await Effect.runPromise(drainToIdle(node.client, "n", FAST));
    expect(node.calls).toEqual([
      "busy:0",
      "place:1",
      "busy:0",
      "release:hold_1",
    ]);
  });

  it.effect.each([
    { label: "an active turn", turns: { active: true, queued: 0 } },
    { label: "a queued turn", turns: { active: false, queued: 1 } },
  ])("defers with no hold for a running Session with $label", ({ turns }) =>
    Effect.gen(function* () {
      const node = fakeNode(1, [0], { running: [turns] });
      const error = yield* Effect.flip(
        drainToIdle(node.client, "n", DEFAULT_DRAIN),
      );
      expect(error.code).toBe("busy");
      expect(node.calls).toEqual(["busy:0"]);
      expect(node.held()).toEqual([]);
    }),
  );

  it.effect("defers a stopped Node on a host short of memory", () =>
    Effect.gen(function* () {
      const scripts: string[] = [];
      const command = Layer.succeed(RemoteCommand, {
        run: (script) =>
          Effect.sync(() => {
            scripts.push(script);
            return {
              exitCode: 0,
              stderr: "",
              stdout: script.includes("MemAvailable")
                ? "mem_available_kib=0\nmem_total_kib=1000\ncpus=2\nload_1m=0.1"
                : "ActiveState=inactive",
            };
          }),
        spawn: () => Effect.die("no process in this test"),
        target: "test-host",
      });
      const error = yield* Effect.flip(
        drainNode(
          { unitName: "maia-node.service" } as Parameters<typeof drainNode>[0],
          "n",
        ).pipe(Effect.provide(command)),
      );
      expect(error.code).toBe("busy");
      expect(error.message).toContain("0% of the memory");
      expect(scripts).toHaveLength(1);
    }),
  );

  it("finds a hold whose confirmation response was lost and releases it", async () => {
    const node = fakeNode(1, [0], {
      lostEveryResponse: false,
      lostFirstResponse: true,
    });
    await Effect.runPromise(drainToIdle(node.client, "n", FAST));
    expect(node.calls).toEqual([
      "busy:0",
      "place:1",
      "place:1",
      "busy:0",
      "release:hold_1",
      "release:hold_1",
    ]);
  });

  it("finds a committed hold when no response ever arrives, and still releases it", async () => {
    const node = fakeNode(1, [0], { lostEveryResponse: true });
    await Effect.runPromise(drainToIdle(node.client, "n", FAST));
    expect(node.calls.at(-1)).toBe("release:hold_1");
    expect(node.calls.filter((call) => call === "place:1")).toHaveLength(3);
  });

  it("repeats the exact confirmation on a retry", async () => {
    const node = fakeNode(1, [0], { lostFirstResponse: true });
    await Effect.runPromise(drainToIdle(node.client, "n", FAST));
    const places = node.confirmations.filter((entry) =>
      entry.includes('"targets"'),
    );
    expect(places).toHaveLength(2);
    expect(new Set(places).size).toBe(1);
    const releases = node.confirmations.filter((entry) =>
      entry.includes('"holdId"'),
    );
    expect(releases).toHaveLength(2);
    expect(new Set(releases).size).toBe(1);
  });

  it("strands a committed hold when the one connection drops", async () => {
    const node = fakeNode(1, [0], { dropConnection: true });
    const error = await Effect.runPromise(
      Effect.flip(drainToIdle(node.client, "n", FAST)),
    );
    // The dead connection cannot release it, and the failure names the hold.
    expect(error.message).toContain("hold_1");
    expect(error.message).toContain("still active");
  });

  it("reaches a committed hold again on a new connection and releases it", async () => {
    const node = fakeNode(1, [0], { dropConnection: true });
    await Effect.runPromise(drainToIdle(reconnecting(node.open), "n", FAST));
    expect(node.calls.at(-1)).toBe("release:hold_1");
  });
});

const restarting = (cut: BusyRestart["cut"]) => ({
  ...DEFAULT_DRAIN,
  busyRestart: { cut },
});

describe("restarting a Node that stays busy", () => {
  it.effect(
    "holds first with no idle check, waits the settle time, then goes ahead with the Sessions still busy",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(3, [2]);
        const cut = yield* Ref.make(0);
        const done = yield* Ref.make(false);
        const drain = yield* Effect.forkChild(
          drainToIdle(node.client, "ab-12", restarting(cut)).pipe(
            Effect.tap(() => Ref.set(done, true)),
          ),
        );
        yield* TestClock.adjust(Duration.toMillis(DEFAULT_DRAIN.wait) - 1000);
        expect(yield* Ref.get(done)).toBe(false);
        expect(node.held()).toEqual(["hold_1"]);
        yield* TestClock.adjust(Duration.seconds(1));
        yield* Fiber.join(drain);
        expect(node.calls[0]).toBe("place:3");
        expect(node.calls.at(-2)).toBe("busy:2");
        expect(node.calls.at(-1)).toBe("release:hold_1");
        expect(node.held()).toEqual([]);
        expect(yield* Ref.get(cut)).toBe(2);
      }),
  );

  it.effect(
    "counts the running Sessions that have an active or queued turn",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(1, [0], {
          running: [
            { active: true, queued: 0 },
            { active: false, queued: 2 },
            { active: false, queued: 0 },
          ],
        });
        const cut = yield* Ref.make(0);
        const drain = yield* Effect.forkChild(
          drainToIdle(node.client, "n", restarting(cut)),
        );
        yield* TestClock.adjust(DEFAULT_DRAIN.wait);
        yield* Fiber.join(drain);
        expect(yield* Ref.get(cut)).toBe(2);
        expect(node.held()).toEqual([]);
      }),
  );

  it.effect("counts no Session when the work ends within the settle wait", () =>
    Effect.gen(function* () {
      const node = fakeNode(1, [1, 0]);
      const cut = yield* Ref.make(0);
      const drain = yield* Effect.forkChild(
        drainToIdle(node.client, "n", restarting(cut)),
      );
      yield* TestClock.adjust(DEFAULT_DRAIN.poll);
      yield* Fiber.join(drain);
      expect(node.calls).toEqual([
        "place:1",
        "busy:1",
        "busy:0",
        "release:hold_1",
      ]);
      expect(yield* Ref.get(cut)).toBe(0);
    }),
  );

  it("still fails the drain, and names the hold, when a hold cannot be released", async () => {
    const node = fakeNode(1, [0], { stuckRelease: true });
    const cut = await Effect.runPromise(Ref.make(0));
    const error = await Effect.runPromise(
      Effect.flip(
        drainToIdle(node.client, "n", { ...FAST, busyRestart: { cut } }),
      ),
    );
    expect(error.message).toContain("hold_1");
    expect(error.message).toContain("still active");
  });

  it("does not go ahead when a hold is refused, and releases what it placed", async () => {
    const node = fakeNode(70, [0], { refuseTargets: 6 });
    const cut = await Effect.runPromise(Ref.make(0));
    const error = await Effect.runPromise(
      Effect.flip(
        drainToIdle(node.client, "n", { ...FAST, busyRestart: { cut } }),
      ),
    );
    expect(error.message).toContain("did not confirm");
    expect(node.held()).toEqual([]);
  });
});
