import { createServer, type Server } from "node:net";

import { Effect, Schedule, type Scope, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { NodeApiReachBind } from "../runtime/node-api/reach-bind/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";
import {
  freePort,
  listenersSince,
  listeningAddresses,
} from "../testing/processes/index.js";

import { makeReach } from "./application.js";
import type { ReachChange } from "./controller.js";
import {
  makeReachDatabaseOperations,
  type ReachDatabaseOperations,
} from "./database-operations.js";

// D-230: these tests open real sockets on 127.0.0.2 and 127.0.0.3, addresses in
// the loopback range, on ports the tests own, and read Linux's socket tables.
// The full-Node tests in run-desktop-node.integration.test.ts cover the real
// server behind the same opener.

const ACTOR = "actor_local_user";
const ADDRESS = "127.0.0.2";
const OTHER_ADDRESS = "127.0.0.3";

type Bound = { readonly bind: NodeApiReachBind };
type Node = {
  readonly before: readonly string[];
  readonly start: ReturnType<typeof startReach>;
  readonly stored: ReturnType<typeof makeReachDatabaseOperations>;
};

/** Opens a socket for a bind. A bind that fails to open fails with a transport error. */
const listen = ({ address, port }: NodeApiReachBind) =>
  Effect.acquireRelease(
    Effect.callback<Server, NodeRuntimeError>((resume) => {
      const socket = createServer();
      socket.once("error", () => {
        resume(
          Effect.fail(
            makeNodeRuntimeError("transport_failed", "The bind did not open."),
          ),
        );
      });
      socket.listen({ host: address, port }, () => {
        resume(Effect.succeed(socket));
      });
    }),
    (socket) =>
      Effect.callback<true>((resume) => {
        socket.close(() => {
          resume(Effect.succeed(true));
        });
      }),
  );

/** Makes the reach operations and applies the stored setting, as a Node does at start. */
const startReach = (database: ReachDatabaseOperations, open: typeof listen) =>
  makeReach(database).pipe(Effect.tap((reach) => reach.start(open)));

type Reach = Effect.Success<ReturnType<typeof startReach>>;

const withNode = (
  use: (node: Node) => Effect.Effect<unknown, unknown, Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            database.close();
          }),
        );
        const stored = makeReachDatabaseOperations(
          database,
          yield* Semaphore.make(1),
        );
        yield* use({
          before: listeningAddresses(),
          start: startReach(stored, listen),
          stored,
        });
      }),
    ).pipe(Effect.timeout("20 seconds")),
  );

const bindOf = async (address = ADDRESS): Promise<Bound> => ({
  bind: { address, port: await freePort(address) },
});

const listenerOf = ({ bind }: Bound): string =>
  `${bind.address}:${String(bind.port)}`;

const confirmChange = (reach: Reach, change: ReachChange, commandId: string) =>
  reach
    .preview(ACTOR, { change, commandId })
    .pipe(Effect.flatMap((shown) => reach.confirm(ACTOR, shown)));

// Stores a setting the way a confirmation does, without applying it.
const storeChange = (node: Node, change: ReachChange, commandId: string) =>
  node.stored
    .previewReach(ACTOR, { change, commandId })
    .pipe(Effect.flatMap((shown) => node.stored.confirmReach(ACTOR, shown)));

// The previous listener closes beside the response, so the table settles soon after.
const settlesTo = (before: readonly string[], expected: readonly string[]) =>
  Effect.suspend(() => {
    const now = listenersSince(before);
    return now.join(",") === expected.join(",")
      ? Effect.void
      : Effect.fail(now);
  }).pipe(Effect.retry({ schedule: Schedule.spaced("25 millis"), times: 80 }));

describe.skipIf(process.platform !== "linux")("reach application", () => {
  it("opens the listener on confirm and writes a receipt", async () => {
    const change = await bindOf();
    await withNode((node) =>
      Effect.gen(function* () {
        const reach = yield* node.start;
        expect(listenersSince(node.before)).toEqual([]);
        expect(yield* reach.show).toEqual({ revision: "0", state: "off" });
        const confirmed = yield* confirmChange(reach, change, "command_open");
        expect(confirmed).toMatchObject({
          ...change,
          applied: { state: "listening" },
          replayed: false,
          revision: "1",
        });
        expect(confirmed.receiptId).not.toBe("");
        expect(listenersSince(node.before)).toEqual([listenerOf(change)]);
        expect(yield* reach.show).toEqual({
          ...change,
          revision: "1",
          state: "listening",
        });
      }),
    );
  });

  it("replays a retry as the same receipt, reports the live listener and opens no second one", async () => {
    const change = await bindOf();
    await withNode((node) =>
      Effect.gen(function* () {
        const reach = yield* node.start;
        const shown = yield* reach.preview(ACTOR, {
          change,
          commandId: "command_retry",
        });
        const first = yield* reach.confirm(ACTOR, shown);
        const again = yield* reach.confirm(ACTOR, shown);
        expect(again).toMatchObject({
          applied: { state: "listening" },
          replayed: true,
        });
        expect(again.receiptId).toBe(first.receiptId);
        expect(listenersSince(node.before)).toEqual([listenerOf(change)]);
      }),
    );
  });

  it("reconciles a retry: a bind that failed to open listens once its port is free", async () => {
    const change = await bindOf();
    await withNode((node) =>
      Effect.gen(function* () {
        const reach = yield* node.start;
        const shown = yield* reach.preview(ACTOR, {
          change,
          commandId: "command_retry_busy",
        });
        const failed = yield* Effect.scoped(
          listen(change.bind).pipe(Effect.andThen(reach.confirm(ACTOR, shown))),
        );
        expect(failed).toMatchObject({
          applied: { code: "transport_failed", state: "failed" },
          replayed: false,
        });
        const retried = yield* reach.confirm(ACTOR, shown);
        expect(retried).toMatchObject({
          applied: { state: "listening" },
          replayed: true,
        });
        expect(listenersSince(node.before)).toEqual([listenerOf(change)]);
      }),
    );
  });

  it("refuses a confirmation without a matching preview and opens nothing", async () => {
    const change = await bindOf();
    await withNode((node) =>
      Effect.gen(function* () {
        const reach = yield* node.start;
        const shown = yield* reach.preview(ACTOR, {
          change,
          commandId: "command_forged",
        });
        const refused = yield* reach
          .confirm(ACTOR, { ...shown, proof: "forged" })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({ code: "storage_conflict" });
        expect(listenersSince(node.before)).toEqual([]);
      }),
    );
  });

  it("refuses a stale revision and keeps the live listener", async () => {
    const first = await bindOf();
    const second = await bindOf(OTHER_ADDRESS);
    await withNode((node) =>
      Effect.gen(function* () {
        const reach = yield* node.start;
        const early = yield* reach.preview(ACTOR, {
          change: first,
          commandId: "command_first",
        });
        const stale = yield* reach.preview(ACTOR, {
          change: second,
          commandId: "command_second",
        });
        yield* reach.confirm(ACTOR, early);
        const refused = yield* reach.confirm(ACTOR, stale).pipe(Effect.flip);
        expect(refused).toMatchObject({ code: "storage_conflict" });
        expect(listenersSince(node.before)).toEqual([listenerOf(first)]);
      }),
    );
  });

  it("replaces the listener when the bind changes and closes it on disable", async () => {
    const first = await bindOf();
    const second = await bindOf(OTHER_ADDRESS);
    await withNode((node) =>
      Effect.gen(function* () {
        const reach = yield* node.start;
        yield* confirmChange(reach, first, "command_first");
        yield* confirmChange(reach, second, "command_second");
        yield* settlesTo(node.before, [listenerOf(second)]);
        const disabled = yield* confirmChange(reach, {}, "command_off");
        expect(disabled).toMatchObject({
          applied: { state: "off" },
          revision: "3",
        });
        yield* settlesTo(node.before, []);
        expect(yield* reach.show).toEqual({ revision: "3", state: "off" });
      }),
    );
  });

  it("reports a bind that will not open and recovers on the next confirmation", async () => {
    const busy = await bindOf();
    const free = await bindOf(OTHER_ADDRESS);
    await withNode((node) =>
      Effect.gen(function* () {
        yield* listen(busy.bind);
        const reach = yield* node.start;
        const failed = yield* confirmChange(reach, busy, "command_busy");
        expect(failed).toMatchObject({
          applied: { code: "transport_failed", state: "failed" },
          revision: "1",
        });
        expect(listenersSince(node.before)).toEqual([listenerOf(busy)]);
        expect(yield* reach.show).toEqual({
          ...busy,
          code: "transport_failed",
          revision: "1",
          state: "failed",
        });
        const recovered = yield* confirmChange(reach, free, "command_free");
        expect(recovered).toMatchObject({
          applied: { state: "listening" },
          revision: "2",
        });
        expect(listenersSince(node.before)).toEqual(
          [listenerOf(busy), listenerOf(free)].sort(),
        );
      }),
    );
  });

  it("applies the stored setting at start", async () => {
    const change = await bindOf();
    await withNode((node) =>
      Effect.gen(function* () {
        yield* storeChange(node, change, "command_stored");
        expect(listenersSince(node.before)).toEqual([]);
        const reach = yield* node.start;
        expect(listenersSince(node.before)).toEqual([listenerOf(change)]);
        expect(yield* reach.show).toMatchObject({ state: "listening" });
      }),
    );
  });

  it("starts without the listener when the stored bind will not open", async () => {
    const busy = await bindOf();
    await withNode((node) =>
      Effect.gen(function* () {
        yield* listen(busy.bind);
        yield* storeChange(node, busy, "command_stored_busy");
        const reach = yield* node.start;
        expect(listenersSince(node.before)).toEqual([listenerOf(busy)]);
        expect(yield* reach.show).toMatchObject({
          code: "transport_failed",
          state: "failed",
        });
      }),
    );
  });
});
