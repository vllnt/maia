import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  EVENT_CURSOR_PREFIX,
  NODE_API_WEBSOCKET_CLOSE_CODES,
} from "@maiaos/protocol";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { expect, it } from "vitest";

import type { ObservationCommitSignal } from "../../../../storage/journal/index.js";
import { quietObservationCommits } from "../../../../testing/observation-commits.js";
import { token } from "../../testing/observation-socket.js";

import { serveEventsWatch } from "./events-watch.js";

const cursor = `${EVENT_CURSOR_PREFIX}${"A".repeat(40)}`;

/** A socket that records the frames sent and the close. */
const fakeSocket = () => {
  const closeListeners = new Set<() => void>();
  const sent: unknown[] = [];
  const closes: { code: number; reason: string }[] = [];
  const socket = {
    close: (code: number, reason: string) => {
      closes.push({ code, reason });
      socket.readyState = NodeWS.WebSocket.CLOSED;
      closeListeners.forEach((listener) => {
        listener();
      });
    },
    off: (event: string, listener: () => void) => {
      if (event === "close") closeListeners.delete(listener);
    },
    on: () => socket,
    once: (event: string, listener: () => void) => {
      if (event === "close") closeListeners.add(listener);
    },
    ping: (_data: Uint8Array, _mask: boolean, done: () => void) => {
      done();
    },
    readyState: NodeWS.WebSocket.OPEN as number,
    send: (text: string, callback: () => void) => {
      // Keeps the first frames, so a long watch does not hold them all.
      if (sent.length < 8) sent.push(JSON.parse(text) as unknown);
      callback();
    },
    terminate: () => {
      socket.readyState = NodeWS.WebSocket.CLOSED;
    },
  };
  Object.assign(socket, { bufferedAmount: 0 });
  return { closes, sent, socket: socket as unknown as NodeWS.WebSocket };
};

const page = {
  events: [{ seq: "1" }],
  head: "1",
  method: "events.read",
  next: cursor,
  oldest: "1",
  status: "ok",
};
const pruned = {
  head: "9",
  method: "events.read",
  next: cursor,
  oldest: "5",
  reason: "position_pruned",
  status: "cursor_reset_required",
};

const empty = { ...page, events: [] };
const invalid = { method: "events.read", status: "invalid_cursor" };
/** What a journal read answers: the result, and whether it reached the head. */
const turn = (result: unknown, caughtUp = true) => ({ caughtUp, result });

const subscribeWith = (credential: string) =>
  ({
    authentication: { scheme: "maia.node.bearer/v1", token: credential },
    kind: "subscribe",
    messageId: "watch_request_01",
    operationId: "events.watch",
    parameters: {},
    protocolVersion: "maia.protocol/v1alpha1",
    schemaVersion: "maia.node-api/v1",
  }) as never;

type Serving = {
  readonly commits?: ObservationCommitSignal;
  readonly credential?: string;
  /** Runs before each read, so a test can move the clock. */
  readonly pause?: Effect.Effect<void>;
  readonly read: (read: number) => unknown;
};

const serve = (socket: NodeWS.WebSocket, serving: Serving) => {
  let reads = 0;
  return serveEventsWatch(socket, {
    database: {
      journalReader: {
        readPage: () =>
          (serving.pause ?? Effect.void).pipe(
            Effect.map(() => serving.read(reads++) as never),
          ),
      },
      observationCommits: serving.commits ?? quietObservationCommits,
    },
    localCredential: token,
    subscribe: subscribeWith(serving.credential ?? token),
  });
};

/** Serves one watcher whose journal answers with the given turns in order. */
const watchReading = async (read: Serving["read"], credential?: string) => {
  const { closes, sent, socket } = fakeSocket();
  await Effect.runPromise(
    serve(socket, {
      read,
      ...(credential === undefined ? {} : { credential }),
    }),
  );
  return { closes, sent };
};

const watchWith = (turns: readonly unknown[]) =>
  watchReading((read) => turns[read]);

const resetClose = (reason: string) => [
  { code: NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired, reason },
];

it("ends a watcher with a gap when retention prunes events after its cursor", async () => {
  const { closes, sent } = await watchWith([turn(page), turn(pruned, false)]);
  expect(sent).toMatchObject([
    { kind: "snapshot" },
    { kind: "event" },
    { data: { next: cursor, reason: "pruned" }, kind: "gap", terminal: true },
  ]);
  expect(closes).toEqual(resetClose("position_pruned"));
});

it("resets a cursor that does not fit at subscription, even when it was pruned", async () => {
  const { closes, sent } = await watchWith([turn(pruned, false)]);
  expect(sent).toMatchObject([
    { data: { reason: "position_pruned" }, kind: "reset", terminal: true },
  ]);
  expect(closes).toEqual(resetClose("position_pruned"));
});

it("ends with an error frame when the cursor is not one this Node issued", async () => {
  const { closes, sent } = await watchWith([turn(invalid, false)]);
  expect(sent).toMatchObject([
    {
      data: { error: { code: "frame_invalid" } },
      kind: "error",
      terminal: true,
    },
  ]);
  expect(closes).toEqual([
    {
      code: NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid,
      reason: "frame_invalid",
    },
  ]);
});

it("closes without reading when the credential does not match", async () => {
  let reads = 0;
  const { closes, sent } = await watchReading(() => {
    reads += 1;
    return turn(page);
  }, "w".repeat(43));
  expect(sent).toEqual([]);
  expect(reads).toBe(0);
  expect(closes).toEqual([
    {
      code: NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
      reason: "authentication_failed",
    },
  ]);
});

it("keeps reading past an empty page that has not reached the head", async () => {
  const { sent } = await watchWith([
    turn(empty, false),
    turn(page),
    turn(pruned, false),
  ]);
  expect(sent).toMatchObject([
    { kind: "snapshot" },
    { kind: "event" },
    { kind: "gap" },
  ]);
});

/** Commits the test raises by hand, and the readers they wake. */
const manualCommits = () => {
  let generation = 0;
  const waiting = new Set<() => void>();
  const signal: ObservationCommitSignal = {
    awaitAfter: (seen) =>
      generation > seen
        ? Effect.void
        : Effect.callback((resume) => {
            const wake = () => {
              resume(Effect.void);
            };
            waiting.add(wake);
            return Effect.sync(() => {
              waiting.delete(wake);
            });
          }),
    generation: Effect.sync(() => generation),
  };
  const commit = Effect.sync(() => {
    generation += 1;
    [...waiting].forEach((wake) => {
      wake();
    });
    waiting.clear();
  });
  return { commit, signal };
};

const settle = Effect.forEach(
  Array.from({ length: 10 }),
  () => Effect.yieldNow,
  { discard: true },
);

const frameKinds = (sent: readonly unknown[]) =>
  sent.map((frame) => (frame as { kind: string }).kind);

it("sends its heartbeat on time while commits for other filters keep arriving", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { commit, signal } = manualCommits();
      const { sent, socket } = fakeSocket();
      const watcher = yield* Effect.forkChild(
        serve(socket, { commits: signal, read: () => turn(empty) }),
      );
      yield* settle;
      yield* Effect.forEach(
        [1, 2, 3, 4],
        () =>
          TestClock.adjust("1 second").pipe(
            Effect.andThen(commit),
            Effect.andThen(settle),
          ),
        { discard: true },
      );
      expect(frameKinds(sent)).toEqual(["snapshot"]);
      yield* TestClock.adjust("1 second");
      yield* settle;
      expect(sent).toMatchObject([
        { kind: "snapshot" },
        { data: { next: cursor }, kind: "heartbeat", terminal: false },
      ]);
      yield* Fiber.interrupt(watcher);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

const MEGABYTE = 1024 * 1024;

/** Heap in use after a full collection; the flag exposes `gc` to a new context. */
const settledHeap = (): number => {
  setFlagsFromString("--expose-gc");
  (runInNewContext("gc") as () => void)();
  return process.memoryUsage().heapUsed;
};

it("sends a due heartbeat while partial reads keep finding nothing", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { sent, socket } = fakeSocket();
      yield* serve(socket, {
        pause: TestClock.adjust("1 second"),
        read: (read) => turn(read < 10 ? empty : pruned, false),
      });
      expect(frameKinds(sent)).toEqual([
        "snapshot",
        "heartbeat",
        "heartbeat",
        "gap",
      ]);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

// The clock stays still, so the ping guard never ends the watch.
it("keeps its memory flat across many turns", async () => {
  const turns = 25_000;
  let early = 0;
  let late = 0;
  const { socket } = fakeSocket();
  await Effect.runPromise(
    serve(socket, {
      read: (read) => {
        if (read === 5000) early = settledHeap();
        if (read === turns) late = settledHeap();
        return read < turns ? turn(page) : turn(pruned, false);
      },
    }).pipe(Effect.provide(TestClock.layer())),
  );
  expect(late).toBeGreaterThan(0);
  // The recursive loop kept about 19 MiB over these turns; this one stays under 1.
  expect(late - early).toBeLessThan(8 * MEGABYTE);
}, 120_000);
