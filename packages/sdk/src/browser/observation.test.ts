import assert from "node:assert/strict";
import test from "node:test";

import {
  NODE_API_PANEL_OBSERVATION_TICKET_PATH,
  NODE_API_PANEL_SESSION_HEADER,
  NODE_API_WEBSOCKET_PROTOCOL,
} from "@maiaos/protocol";
import { Cause, Effect, Exit, Fiber, Option, Stream } from "effect";
import { TestClock } from "effect/testing";

import { MaiaClientError } from "../request/index.js";

import { createBrowserNodeChangeSource } from "./observation.js";
import type { BrowserWebSocket } from "./options.js";

const ORIGIN = "http://127.0.0.1:41000";
const ticketOf = (n: number) => String(n).repeat(43).slice(0, 43);
const cursorOf = (n: number) => `scur_${String(n).repeat(48)}`;

/** One scripted socket step: a frame body, a binary frame or a dropped socket. */
type Step = "binary" | "drop" | Record<string, unknown>;

const observationFrame = (body: Record<string, unknown>, cursor: string) => ({
  checkpoint: {
    coverage: "complete",
    cursor,
    eventCursor: "9",
    instanceId: "instance_one",
    policyRevision: "1",
    principalId: "principal_one",
    scopeDigest: `sha256:${"a".repeat(64)}`,
  },
  operationId: "observe.events",
  protocolVersion: "maia.protocol/v1alpha1",
  schemaVersion: "maia.node-api/v1",
  sequence: "1",
  streamId: "stream_one",
  terminal: false,
  ...body,
});

const commit = (revision: string, cursor: string) =>
  observationFrame(
    {
      data: {
        records: [
          {
            aggregateId: "session_one",
            aggregateRevision: revision,
            aggregateType: "session",
            eventCursor: "9",
            eventType: "turn.completed",
            recordedAt: "2026-11-26T10:00:00.000Z",
            schemaVersion: "maia.node-observation/v1",
          },
        ],
      },
      kind: "event",
    },
    cursor,
  );

type Listener = (event: { readonly data?: unknown }) => void;

type FakeSocket = BrowserWebSocket & {
  readonly closes: (number | undefined)[];
  readonly protocols: readonly string[];
  readonly sent: string[];
  readonly url: string;
};

/**
 * Sockets that open on the next turn and answer the subscribe frame with
 * their script, each frame correlated with that frame's message ID.
 */
const scriptedSockets = (scripts: readonly (readonly Step[])[]) => {
  const sockets: FakeSocket[] = [];
  const factory = (url: string, protocols: readonly string[]) => {
    const listeners = new Map<string, Listener[]>();
    const emit = (type: string, event: { readonly data?: unknown } = {}) => {
      (listeners.get(type) ?? []).forEach((listener) => {
        listener(event);
      });
    };
    const script = scripts[sockets.length] ?? [];
    const socket: FakeSocket = {
      addEventListener: (type, listener) => {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
      close: (code) => {
        socket.closes.push(code);
      },
      closes: [],
      protocols,
      send: (data) => {
        socket.sent.push(data);
        const { messageId } = JSON.parse(data) as { messageId: string };
        script.forEach((step) => {
          if (step === "drop") emit("close", {});
          else if (step === "binary")
            emit("message", { data: new Uint8Array(1) });
          else
            emit("message", {
              data: JSON.stringify({ ...step, correlationId: messageId }),
            });
        });
      },
      sent: [],
      url,
    };
    sockets.push(socket);
    setImmediate(() => {
      emit("open");
    });
    return socket;
  };
  return { factory, sockets };
};

type TicketRequest = { readonly headers: Headers; readonly url: string };

/** A fetch that issues tickets 1, 2, … or answers every request with `status`. */
const ticketFetch = (status = 200, body?: unknown) => {
  const requests: TicketRequest[] = [];
  const fetch: typeof globalThis.fetch = (input, init = {}) => {
    requests.push({ headers: new Headers(init.headers), url: String(input) });
    return Promise.resolve(
      Response.json(
        body ?? {
          expiresAt: "2026-11-26T10:00:30.000Z",
          ticket: ticketOf(requests.length),
        },
        { status },
      ),
    );
  };
  return { fetch, requests };
};

const settle = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

/** Fails once the stream has had every clock step and more turns without reaching `count` items. */
const stalled = (count: number) =>
  Effect.andThen(
    Effect.forEach(Array.from({ length: 20 }), () => settle, { discard: true }),
    Effect.fail(
      new MaiaClientError(
        "transport_failure",
        `The stream stopped before ${String(count)} items.`,
      ),
    ),
  );

const run = <TValue>(
  stream: Stream.Stream<TValue, MaiaClientError>,
  count: number,
) =>
  Effect.runPromiseExit(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(stream, count)),
      );
      yield* Effect.forEach(
        Array.from({ length: 16 }),
        () =>
          Effect.andThen(
            Effect.andThen(settle, settle),
            TestClock.adjust("500 millis"),
          ),
        { discard: true },
      );
      return yield* Effect.raceFirst(Fiber.join(fiber), stalled(count));
    }).pipe(Effect.provide(TestClock.layer())),
  );

const sourceOf = (
  fetch: typeof globalThis.fetch,
  webSocket: ReturnType<typeof scriptedSockets>["factory"],
  onSignedOut?: () => void,
) => {
  let next = 0;
  return createBrowserNodeChangeSource({
    fetch,
    nextId: () => Effect.sync(() => `request_${String((next += 1))}`),
    ...(onSignedOut === undefined ? {} : { onSignedOut }),
    origin: ORIGIN,
    session: () => "session_value",
    webSocket,
  });
};

const subscribeFrames = (sockets: readonly FakeSocket[]) =>
  sockets.map(
    (socket) =>
      JSON.parse(socket.sent[0] ?? "{}") as {
        readonly authentication: { readonly token: string };
        readonly operationId: string;
        readonly parameters: { readonly afterCursor?: string };
      },
  );

const failureOf = (exit: Exit.Exit<unknown, MaiaClientError>) => {
  assert.ok(Exit.isFailure(exit));
  const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
  assert.ok(error instanceof MaiaClientError);
  return error;
};

void test("each subscription takes its own ticket, and after a dropped socket it tickets again and resumes from the last cursor", async () => {
  const tickets = ticketFetch();
  const { factory, sockets } = scriptedSockets([
    [commit("1", cursorOf(1)), "drop"],
    [commit("2", cursorOf(2))],
  ]);
  const exit = await run(
    sourceOf(tickets.fetch, factory).watchNodeChanges("instance_one"),
    2,
  );
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(
    [...exit.value].map((change) =>
      change.kind === "records" ? change.changed?.[0]?.revision : change.kind,
    ),
    ["1", "2"],
  );
  assert.deepEqual(
    tickets.requests.map(({ headers, url }) => [
      url,
      headers.get(NODE_API_PANEL_SESSION_HEADER),
    ]),
    [
      [`${ORIGIN}${NODE_API_PANEL_OBSERVATION_TICKET_PATH}`, "session_value"],
      [`${ORIGIN}${NODE_API_PANEL_OBSERVATION_TICKET_PATH}`, "session_value"],
    ],
  );
  assert.deepEqual(
    sockets.map(({ protocols, url }) => [url, protocols]),
    [
      [
        `ws://127.0.0.1:41000/panel/api/observations?ticket=${ticketOf(1)}`,
        [NODE_API_WEBSOCKET_PROTOCOL],
      ],
      [
        `ws://127.0.0.1:41000/panel/api/observations?ticket=${ticketOf(2)}`,
        [NODE_API_WEBSOCKET_PROTOCOL],
      ],
    ],
  );
  assert.deepEqual(
    subscribeFrames(sockets).map(({ authentication, parameters }) => [
      authentication.token,
      parameters.afterCursor,
    ]),
    [
      [ticketOf(1), undefined],
      [ticketOf(2), cursorOf(1)],
    ],
  );
});

void test("a Session watch subscribes to session.attach on the panel socket with its ticket", async () => {
  const tickets = ticketFetch();
  const { factory, sockets } = scriptedSockets([
    [
      {
        data: {
          epoch: "epoch_one",
          mode: "snapshot",
          sessionId: "session_one",
        },
        kind: "attached",
        operationId: "session.attach",
        protocolVersion: "maia.protocol/v1alpha1",
        schemaVersion: "maia.node-api/v1",
        streamId: "stream_one",
        terminal: false,
      },
    ],
  ]);
  const exit = await run(
    sourceOf(tickets.fetch, factory).watchSession("session_one"),
    1,
  );
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual([...exit.value], [{ kind: "resync" }]);
  const [subscribe] = subscribeFrames(sockets);
  assert.equal(subscribe?.operationId, "session.attach");
  assert.equal(subscribe?.authentication.token, ticketOf(1));
});

void test("interrupting the stream closes its socket", async () => {
  const tickets = ticketFetch();
  const { factory, sockets } = scriptedSockets([[commit("1", cursorOf(1))]]);
  const exit = await run(
    sourceOf(tickets.fetch, factory).watchNodeChanges("instance_one"),
    1,
  );
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(
    sockets.map(({ closes }) => closes),
    [[1000]],
  );
});

void test("a refused session tells the host and fails typed before any socket opens", async () => {
  const tickets = ticketFetch(401, { error: "unauthorized" });
  const { factory, sockets } = scriptedSockets([]);
  let signedOut = 0;
  const exit = await run(
    sourceOf(tickets.fetch, factory, () => {
      signedOut += 1;
    }).watchNodeChanges("instance_one"),
    1,
  );
  assert.equal(failureOf(exit).code, "transport_failure");
  assert.equal(signedOut, 1);
  assert.equal(sockets.length, 0);
});

void test("an invalid ticket fails as an invalid response before any socket opens", async () => {
  const tickets = ticketFetch(200, { ticket: "short" });
  const { factory, sockets } = scriptedSockets([]);
  const exit = await run(
    sourceOf(tickets.fetch, factory).watchNodeChanges("instance_one"),
    1,
  );
  assert.equal(failureOf(exit).code, "transport_failure");
  assert.equal(
    (failureOf(exit).cause as MaiaClientError | undefined)?.code,
    "invalid_response",
  );
  assert.equal(sockets.length, 0);
});

void test("a schema-invalid or binary frame fails the stream as an invalid response", async () => {
  const invalid = commit("1", "not_a_cursor");
  const outcomes = await Promise.all(
    [[invalid], ["binary" as const]].map(async (script) => {
      const { factory } = scriptedSockets([script]);
      const exit = await run(
        sourceOf(ticketFetch().fetch, factory).watchNodeChanges("instance_one"),
        1,
      );
      return failureOf(exit).code;
    }),
  );
  assert.deepEqual(outcomes, ["invalid_response", "invalid_response"]);
});
