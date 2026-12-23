import { it } from "@effect/vitest";
import {
  type BridgeServerFrame,
  MAIA_PROTOCOL_VERSION,
  MAX_BRIDGE_IN_FLIGHT,
  MAX_BRIDGE_STREAMS,
  NODE_API_SCHEMA_VERSION,
  type SessionAttachFrame,
} from "@maiaos/protocol";
import { MaiaClientError, type MaiaTransport } from "@maiaos/sdk";
import { decodeServerFrame } from "@maiaos/sdk/node/effect";
import {
  type Cause,
  Clock,
  Duration,
  Effect,
  Fiber,
  Queue,
  Sink,
  Stdio,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  type BridgeBackend,
  type Output,
  serveRequests,
  writeFrames,
} from "./server.js";

const encoder = new TextEncoder();

type Socket = {
  closed: boolean;
  readonly frames: Queue.Queue<
    SessionAttachFrame,
    Cause.Done | MaiaClientError
  >;
};

const heartbeat = (sequence: number, terminal = false): SessionAttachFrame =>
  terminal
    ? {
        correlationId: "s",
        data: { reason: "server_shutdown", recovery: "reattach-after-cursor" },
        kind: "resync",
        operationId: "session.attach",
        protocolVersion: MAIA_PROTOCOL_VERSION,
        schemaVersion: NODE_API_SCHEMA_VERSION,
        streamId: "stream_1",
        terminal: true,
      }
    : {
        correlationId: "s",
        data: { sequence },
        kind: "heartbeat",
        operationId: "session.attach",
        protocolVersion: MAIA_PROTOCOL_VERSION,
        schemaVersion: NODE_API_SCHEMA_VERSION,
        streamId: "stream_1",
        terminal: false,
      };

const subscribeFrame = (
  messageId: string,
  extra: Record<string, unknown> = {},
  operationId = "session.attach",
) => ({
  envelope: {
    kind: "subscribe",
    messageId,
    operationId,
    parameters: { sessionId: "session_1" },
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
  },
  type: "subscribe",
  ...extra,
});

const requestFrame = (messageId: string) => ({
  envelope: {
    kind: "request",
    messageId,
    payload: { method: "node.status", parameters: {} },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  },
  type: "request",
});

/** What a frame says, for comparing a run of them. */
const describeFrame = (frame: BridgeServerFrame | undefined): string => {
  if (frame === undefined) return "invalid";
  if (frame.type === "item")
    return `item:${frame.messageId}:${String(frame.frame.kind === "heartbeat" ? (frame.frame.data as { sequence: number }).sequence : frame.frame.kind)}`;
  if (frame.type === "end")
    return `end:${frame.messageId}:${frame.reason === "failure" ? frame.code : frame.reason}`;
  if (frame.type === "failure")
    return `failure:${frame.messageId}:${frame.code}`;
  return frame.type === "response"
    ? `response:${String(frame.envelope.correlationId)}`
    : frame.type;
};

/** Lets every runnable fiber step, until `ready` holds. */
const until = (ready: () => boolean): Effect.Effect<void> =>
  Effect.suspend(() =>
    ready() ? Effect.void : Effect.yieldNow.pipe(Effect.andThen(until(ready))),
  );

/** The bridge server over fake standard input, a fake Node and its sockets. */
/** A correction of the wall clock, in milliseconds; the monotonic clock does not move. */
type WallSkew = { offset: number };

/** The test clock with its wall time moved by `skew`. */
const skewedClock = (clock: Clock.Clock, skew: WallSkew): Clock.Clock => ({
  currentTimeMillis: Effect.sync(
    () => clock.currentTimeMillisUnsafe() + skew.offset,
  ),
  currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe() + skew.offset,
  currentTimeNanos: Effect.sync(
    () => clock.currentTimeNanosUnsafe() + BigInt(skew.offset) * 1_000_000n,
  ),
  currentTimeNanosUnsafe: () =>
    clock.currentTimeNanosUnsafe() + BigInt(skew.offset) * 1_000_000n,
  monotonicTimeNanos: clock.monotonicTimeNanos,
  monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
  sleep: (duration) => clock.sleep(duration),
});

const startWith = (stdout?: Stdio.Stdio["stdout"], skew?: WallSkew) =>
  Effect.gen(function* () {
    const input = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const output: Output = {
      at: 0,
      queue: yield* Queue.bounded<string, Cause.Done>(MAX_BRIDGE_IN_FLIGHT * 2),
    };
    const sockets = new Map<string, Socket>();
    const attached: string[] = [];
    const held = new Map<string, (response: unknown) => void>();
    const refusals = new Set<string>();
    const transport: MaiaTransport = {
      request: (envelope) =>
        new Promise((resolve) => {
          held.set(envelope.messageId, resolve);
        }),
    };
    const backend: BridgeBackend = {
      attach: (envelope) =>
        Effect.gen(function* () {
          const messageId = String(envelope.messageId);
          attached.push(messageId);
          if (refusals.has(messageId))
            return yield* Effect.fail(
              new MaiaClientError("invalid_request", "No."),
            );
          const frames = yield* Queue.unbounded<
            SessionAttachFrame,
            Cause.Done | MaiaClientError
          >();
          const socket: Socket = { closed: false, frames };
          sockets.set(messageId, socket);
          return Stream.fromQueue(frames).pipe(
            Stream.ensuring(
              Effect.sync(() => {
                socket.closed = true;
              }),
            ),
          );
        }),
      coordinator: transport,
      transport,
    };
    const stdio = Stdio.make({
      args: Effect.succeed([]),
      stderr: () => Sink.drain,
      stdin: Stream.fromQueue(input),
      stdout: stdout ?? (() => Sink.drain),
    });
    const clock =
      skew === undefined
        ? yield* Clock.Clock
        : skewedClock(yield* Clock.Clock, skew);
    if (stdout !== undefined)
      yield* Effect.forkScoped(
        writeFrames(stdio, output).pipe(
          Effect.provideService(Clock.Clock, clock),
        ),
      );
    const server = yield* Effect.forkChild(
      serveRequests(stdio, output, backend).pipe(
        Effect.provideService(Clock.Clock, clock),
      ),
    );
    const next = Queue.take(output.queue).pipe(
      Effect.orDie,
      Effect.map((line) => decodeServerFrame(line)),
    );
    return {
      attached,
      end: Queue.end(input),
      held,
      next,
      nextFrames: (count: number) =>
        Effect.forEach(Array.from({ length: count }), () =>
          next.pipe(Effect.map(describeFrame)),
        ),
      pending: Queue.size(output.queue),
      refusals,
      send: (frame: object) =>
        Queue.offer(input, encoder.encode(`${JSON.stringify(frame)}\n`)),
      server,
      socket: (messageId: string) =>
        until(() => sockets.has(messageId)).pipe(
          Effect.flatMap(() => {
            const socket = sockets.get(messageId);
            return socket === undefined
              ? Effect.die("The fake Node opened no socket.")
              : Effect.succeed(socket);
          }),
        ),
      sockets,
    };
  });

const start = startWith();

/** Four streams that keep the output busy, eight replies, then refusals queued behind them. */
const crowd = (slow: Stdio.Stdio["stdout"], skew?: WallSkew) =>
  Effect.gen(function* () {
    const bridge = yield* startWith(slow, skew);
    const busy = ["s1", "s2", "s3", "s4"];
    yield* Effect.forEach(busy, (id) => bridge.send(subscribeFrame(id)), {
      discard: true,
    });
    yield* Effect.forEach(busy, (id) =>
      bridge.socket(id).pipe(
        Effect.flatMap((socket) =>
          Queue.offerAll(
            socket.frames,
            Array.from({ length: 30 }, (_, index) => heartbeat(index)),
          ),
        ),
      ),
    );
    const calls = Array.from(
      { length: MAX_BRIDGE_IN_FLIGHT },
      (_, index) => `r${String(index + 1)}`,
    );
    yield* Effect.forEach(calls, (id) => bridge.send(requestFrame(id)), {
      discard: true,
    });
    yield* until(() => bridge.held.size === MAX_BRIDGE_IN_FLIGHT);
    // Eight replies wait for room ahead of the refusals.
    bridge.held.forEach((resolve, messageId) => {
      resolve({ correlationId: messageId, kind: "response" });
    });
    yield* Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow);
    const extra = Array.from({ length: 40 }, (_, index) => `x${String(index)}`);
    yield* Effect.forEach(extra, (id) => bridge.send(subscribeFrame(id)), {
      discard: true,
    });
    return bridge;
  });
const seconds = (count: number) =>
  Effect.forEach(
    Array.from({ length: count }),
    () => TestClock.adjust(Duration.seconds(1)),
    { discard: true },
  );

/** A client that finishes one frame every 3 s. */
const slowStdout: Stdio.Stdio["stdout"] = () =>
  Sink.forEach(() => Effect.sleep(Duration.seconds(3)));

/** The first frame finishes at 1 s and the sink finishes no other. */
const stopsAfterOne: Stdio.Stdio["stdout"] = () => {
  let finished = 0;
  return Sink.forEach(() =>
    finished === 0
      ? Effect.sleep(Duration.seconds(1)).pipe(
          Effect.andThen(
            Effect.sync(() => {
              finished += 1;
            }),
          ),
        )
      : Effect.never,
  );
};
const open = (bridge: { readonly sockets: Map<string, Socket> }) =>
  [...bridge.sockets.values()].every((socket) => !socket.closed);

/** Stalled at 1 s: the sockets stay open until 11 s, then close; `moveWall` runs at 2 s. */
const stalled = (moveWall?: (skew: WallSkew) => void) =>
  Effect.gen(function* () {
    const skew: WallSkew = { offset: 0 };
    const bridge = yield* crowd(stopsAfterOne, skew);
    yield* seconds(2);
    moveWall?.(skew);
    yield* seconds(8);
    expect(open(bridge)).toBe(true);
    yield* seconds(1);
    yield* Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow);
    expect(bridge.sockets.size).toBe(4);
    expect(open(bridge)).toBe(false);
    yield* seconds(6);
    expect(yield* Fiber.join(bridge.server)).toBe(69);
  });

describe("bridge streams", () => {
  it.effect(
    "serves a subscription's items in order, then ends it completed",
    () =>
      Effect.gen(function* () {
        const bridge = yield* start;
        yield* bridge.send(subscribeFrame("s1"));
        const socket = yield* bridge.socket("s1");
        yield* Queue.offerAll(socket.frames, [
          heartbeat(1),
          heartbeat(2),
          heartbeat(3),
          heartbeat(0, true),
        ]);
        expect(yield* bridge.nextFrames(5)).toEqual([
          "item:s1:1",
          "item:s1:2",
          "item:s1:3",
          "item:s1:resync",
          "end:s1:completed",
        ]);
        expect(socket.closed).toBe(true);
      }),
  );

  it.effect(
    "closes the Node's socket and ends the stream when the client unsubscribes",
    () =>
      Effect.gen(function* () {
        const bridge = yield* start;
        yield* bridge.send(subscribeFrame("s1"));
        const socket = yield* bridge.socket("s1");
        yield* Queue.offer(socket.frames, heartbeat(1));
        expect(yield* bridge.nextFrames(1)).toEqual(["item:s1:1"]);
        yield* bridge.send({ messageId: "s1", type: "unsubscribe" });
        expect(yield* bridge.nextFrames(1)).toEqual(["end:s1:unsubscribed"]);
        expect(socket.closed).toBe(true);
        // The slot is free again: the same ID subscribes anew.
        yield* bridge.send(subscribeFrame("s1"));
        yield* until(() => bridge.attached.length === 2);
      }),
  );

  it.effect("ignores an unsubscribe for a stream it does not hold", () =>
    Effect.gen(function* () {
      const bridge = yield* start;
      yield* bridge.send({ messageId: "nobody", type: "unsubscribe" });
      yield* bridge.send(subscribeFrame("s1"));
      const socket = yield* bridge.socket("s1");
      yield* Queue.offer(socket.frames, heartbeat(1));
      expect(yield* bridge.nextFrames(1)).toEqual(["item:s1:1"]);
    }),
  );

  it.effect(
    "holds a stream's slot until its end is written, so a stopped output cannot pile up endings",
    () =>
      Effect.gen(function* () {
        const bridge = yield* start;
        const settle = Effect.forEach(
          Array.from({ length: 50 }),
          () => Effect.yieldNow,
        );
        // A busy neighbour fills the output, so every ending waits for room.
        yield* bridge.send(subscribeFrame("busy"));
        const busy = yield* bridge.socket("busy");
        yield* Queue.offerAll(
          busy.frames,
          Array.from({ length: 20 }, (_, index) => heartbeat(index)),
        );
        yield* Effect.forEach(["s1", "s2", "s3"], (id) =>
          Effect.gen(function* () {
            yield* bridge.send(subscribeFrame(id));
            yield* bridge.socket(id);
            yield* bridge.send({ messageId: id, type: "unsubscribe" });
            yield* settle;
          }),
        );
        // Four streams hold their slots, three of them to write an ending.
        yield* bridge.send(subscribeFrame("s4"));
        yield* settle;
        expect(bridge.attached).toEqual(["busy", "s1", "s2", "s3"]);
      }),
  );

  it.effect(
    "answers a burst of refusals to a client that reads, without closing",
    () =>
      Effect.gen(function* () {
        const bridge = yield* start;
        // Eight held requests use every permit; the rest get a refusal each.
        yield* Effect.forEach(
          Array.from({ length: 96 }, (_, index) => `r${String(index)}`),
          (id) => bridge.send(requestFrame(id)),
        );
        const replies = yield* bridge.nextFrames(88);
        expect(replies.every((reply) => reply.endsWith(":saturated"))).toBe(
          true,
        );
        expect(bridge.server.pollUnsafe()).toBeUndefined();
      }),
  );

  describe("while the client reads slowly", () => {
    it.effect(
      "keeps a bridge whose client finishes a frame every 3 s, with refusals behind busy streams",
      () =>
        Effect.gen(function* () {
          const bridge = yield* crowd(slowStdout);
          yield* bridge.end;
          yield* seconds(1500);
          expect(yield* Fiber.join(bridge.server)).toBe(0);
        }),
    );

    it.effect("ends the bridge 10 s after the last finished frame", () =>
      stalled(),
    );

    it.effect("is not delayed by a wall clock moved back 30 s", () =>
      stalled((skew) => {
        skew.offset = -30_000;
      }),
    );

    it.effect("is not hastened by a wall clock moved forward 30 s", () =>
      Effect.gen(function* () {
        const skew: WallSkew = { offset: 0 };
        const bridge = yield* crowd(slowStdout, skew);
        // The writer last moved at 9 s; the wait ends at 10 s.
        yield* seconds(9);
        skew.offset = 30_000;
        yield* bridge.end;
        yield* seconds(1500);
        expect(yield* Fiber.join(bridge.server)).toBe(0);
      }),
    );
  });

  describe("while the reader of standard output has stopped", () => {
    /** Four streams, one of them busy enough to fill the output; nothing reads it. */
    const blocked = Effect.gen(function* () {
      const bridge = yield* start;
      yield* bridge.send(subscribeFrame("busy"));
      const busy = yield* bridge.socket("busy");
      yield* Queue.offerAll(
        busy.frames,
        Array.from({ length: 30 }, (_, index) => heartbeat(index)),
      );
      yield* Effect.forEach(["s1", "s2", "s3"], (id) =>
        bridge.send(subscribeFrame(id)),
      );
      yield* Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow);
      return bridge;
    });
    const drained = TestClock.adjust(Duration.seconds(16));

    it.effect("exits 0 and closes every socket when the input ends", () =>
      Effect.gen(function* () {
        const bridge = yield* blocked;
        yield* bridge.end;
        yield* drained;
        expect(yield* Fiber.join(bridge.server)).toBe(0);
        expect([...bridge.sockets.values()].every((s) => s.closed)).toBe(true);
      }),
    );

    it.effect("exits 65 on a protocol violation", () =>
      Effect.gen(function* () {
        const bridge = yield* blocked;
        yield* bridge.send({ type: "nonsense" });
        yield* drained;
        expect(yield* Fiber.join(bridge.server)).toBe(65);
        expect([...bridge.sockets.values()].every((s) => s.closed)).toBe(true);
      }),
    );

    it.effect("exits 69 when no waiting refusal frees within the window", () =>
      Effect.gen(function* () {
        const bridge = yield* blocked;
        yield* Effect.forEach(
          Array.from({ length: 6 }, (_, index) => `x${String(index)}`),
          (id) => bridge.send(subscribeFrame(id)),
        );
        yield* drained;
        expect(yield* Fiber.join(bridge.server)).toBe(69);
      }),
    );

    it.effect(
      "refuses a fifth subscribe without stopping the reader, so the input still ends",
      () =>
        Effect.gen(function* () {
          const bridge = yield* blocked;
          yield* bridge.send(subscribeFrame("s5"));
          yield* bridge.end;
          yield* drained;
          expect(yield* Fiber.join(bridge.server)).toBe(0);
          expect(bridge.attached).not.toContain("s5");
        }),
    );
  });

  it.effect("closes every socket when its input ends, and exits 0", () =>
    Effect.gen(function* () {
      const bridge = yield* start;
      yield* bridge.send(subscribeFrame("s1"));
      yield* bridge.send(subscribeFrame("s2"));
      const [first, second] = yield* Effect.all([
        bridge.socket("s1"),
        bridge.socket("s2"),
      ]);
      yield* bridge.end;
      expect(yield* Fiber.join(bridge.server)).toBe(0);
      expect([first.closed, second.closed]).toEqual([true, true]);
    }),
  );

  it.effect("refuses a stream past the cap cleanly and keeps the others", () =>
    Effect.gen(function* () {
      const bridge = yield* start;
      const ids = Array.from(
        { length: MAX_BRIDGE_STREAMS + 1 },
        (_, index) => `s${String(index + 1)}`,
      );
      yield* Effect.forEach(ids, (id) => bridge.send(subscribeFrame(id)), {
        discard: true,
      });
      expect(yield* bridge.nextFrames(1)).toEqual(["end:s5:saturated"]);
      expect(bridge.sockets.has("s5")).toBe(false);
      const first = yield* bridge.socket("s1");
      yield* Queue.offer(first.frames, heartbeat(7));
      expect(yield* bridge.nextFrames(1)).toEqual(["item:s1:7"]);
    }),
  );

  it.effect("keeps every request permit while the streams are open", () =>
    Effect.gen(function* () {
      const bridge = yield* start;
      const streams = Array.from(
        { length: MAX_BRIDGE_STREAMS },
        (_, index) => `s${String(index + 1)}`,
      );
      yield* Effect.forEach(streams, (id) => bridge.send(subscribeFrame(id)), {
        discard: true,
      });
      const requests = Array.from(
        { length: MAX_BRIDGE_IN_FLIGHT },
        (_, index) => `r${String(index + 1)}`,
      );
      yield* Effect.forEach(requests, (id) => bridge.send(requestFrame(id)), {
        discard: true,
      });
      yield* until(() => bridge.held.size === MAX_BRIDGE_IN_FLIGHT);
      // Every request took a permit beside the streams; one more finds none left.
      yield* bridge.send(requestFrame("r9"));
      expect(yield* bridge.nextFrames(1)).toEqual(["failure:r9:saturated"]);
      const socket = yield* bridge.socket("s1");
      yield* Queue.offer(socket.frames, heartbeat(1));
      expect(yield* bridge.nextFrames(1)).toEqual(["item:s1:1"]);
      bridge.held.forEach((resolve, messageId) => {
        resolve({ correlationId: messageId, kind: "response" });
      });
      const answered = yield* bridge.nextFrames(MAX_BRIDGE_IN_FLIGHT);
      expect([...answered].sort()).toEqual(
        requests.map((id) => `response:${id}`).sort(),
      );
    }),
  );

  it.effect(
    "ends a reader that falls behind as lost, with the items it had in order and its socket closed",
    () =>
      Effect.gen(function* () {
        const bridge = yield* start;
        yield* bridge.send(subscribeFrame("s1"));
        const socket = yield* bridge.socket("s1");
        // Nothing reads the output, so the stream's queue fills and overflows.
        yield* Queue.offerAll(
          socket.frames,
          Array.from({ length: 400 }, (_, index) => heartbeat(index + 1)),
        );
        yield* until(() => socket.closed);
        const drained: string[] = [];
        const drain: Effect.Effect<void> = Effect.gen(function* () {
          const line = describeFrame(yield* bridge.next);
          drained.push(line);
          if (!line.startsWith("end:")) yield* drain;
        });
        yield* drain;
        expect(drained.at(-1)).toBe("end:s1:lost");
        const sequences = drained.slice(0, -1);
        expect(sequences.length).toBeGreaterThan(0);
        expect(sequences.length).toBeLessThan(400);
        expect(sequences).toEqual(
          sequences.map((_, index) => `item:s1:${String(index + 1)}`),
        );
      }),
  );

  it.effect(
    "ends a stream lost when its socket drops or closes before a terminal frame",
    () =>
      Effect.gen(function* () {
        const bridge = yield* start;
        yield* bridge.send(subscribeFrame("s1"));
        yield* bridge.send(subscribeFrame("s2"));
        const [dropped, quiet] = yield* Effect.all([
          bridge.socket("s1"),
          bridge.socket("s2"),
        ]);
        yield* Queue.fail(
          dropped.frames,
          new MaiaClientError("transport_failure", "x"),
        );
        yield* Queue.end(quiet.frames);
        const ends = yield* bridge.nextFrames(2);
        expect([...ends].sort()).toEqual(["end:s1:lost", "end:s2:lost"]);
      }),
  );

  it.effect(
    "keeps the code of a failure that is no lost transport, so the client does not retry it forever",
    () =>
      Effect.gen(function* () {
        const bridge = yield* start;
        yield* bridge.send(subscribeFrame("s1"));
        const socket = yield* bridge.socket("s1");
        yield* Queue.fail(
          socket.frames,
          new MaiaClientError("remote_error", "x"),
        );
        expect(yield* bridge.nextFrames(1)).toEqual(["end:s1:remote_error"]);
      }),
  );

  it.effect(
    "ends a remote attach whose observation closed 4401 as remote_error, never lost (D-449)",
    () =>
      Effect.gen(function* () {
        const bridge = yield* start;
        yield* bridge.send(subscribeFrame("s1"));
        const socket = yield* bridge.socket("s1");
        // The error the SDK reads from a 4401 close (packages/sdk/src/node/transport/observation.test.ts).
        yield* Queue.fail(
          socket.frames,
          new MaiaClientError(
            "remote_error",
            "The Maia Node API observation authentication failed.",
            {
              remoteError: {
                code: "authentication_failed",
                message: "The Maia Node API observation authentication failed.",
                retryable: false,
              },
              synthetic: true,
            },
          ),
        );
        expect(yield* bridge.nextFrames(1)).toEqual(["end:s1:remote_error"]);
      }),
  );

  it.effect(
    "refuses a coordinator's subscribe: the Node API's observation socket has no coordinator gate",
    () =>
      Effect.gen(function* () {
        const bridge = yield* start;
        yield* bridge.send(subscribeFrame("s1", { principal: "coordinator" }));
        expect(yield* bridge.nextFrames(1)).toEqual(["end:s1:role_denied"]);
        expect(bridge.attached).toEqual([]);
      }),
  );

  it.effect(
    "refuses an operation outside its allow-list, a repeated ID and an attach the Node rejects",
    () =>
      Effect.gen(function* () {
        const bridge = yield* start;
        yield* bridge.send(subscribeFrame("t1", {}, "terminal.attach"));
        expect(yield* bridge.nextFrames(1)).toEqual([
          "end:t1:stream_unsupported",
        ]);
        yield* bridge.send(subscribeFrame("s1"));
        yield* bridge.socket("s1");
        yield* bridge.send(subscribeFrame("s1"));
        expect(yield* bridge.nextFrames(1)).toEqual(["end:s1:invalid_request"]);
        expect(bridge.attached).toEqual(["s1"]);
        bridge.refusals.add("s2");
        yield* bridge.send(subscribeFrame("s2"));
        expect(yield* bridge.nextFrames(1)).toEqual(["end:s2:invalid_request"]);
        // The refused stream holds no slot: four more still open.
        yield* Effect.forEach(
          ["s3", "s4", "s5"],
          (id) => bridge.send(subscribeFrame(id)),
          { discard: true },
        );
        yield* until(() => bridge.sockets.size === 4);
      }),
  );

  it.effect(
    "refuses a request outside the protocol window with the update prompt and forwards nothing",
    () =>
      Effect.gen(function* () {
        const bridge = yield* start;
        const { envelope } = requestFrame("r1");
        yield* bridge.send({
          ...requestFrame("r1"),
          envelope: { ...envelope, protocolVersion: "maia.protocol/v2" },
        });
        expect(yield* bridge.next).toMatchObject({
          code: "remote_error",
          messageId: "r1",
          remoteError: { code: "protocol_incompatible", retryable: false },
          type: "failure",
        });
        // The Node transport never saw the request: no write could happen.
        expect(bridge.held.size).toBe(0);
        // A request on the supported version still reaches it.
        yield* bridge.send(requestFrame("r2"));
        yield* until(() => bridge.held.has("r2"));
      }),
  );
});
