import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import type { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import {
  EVENT_KIND_REGISTRY,
  type EventsWatchFrame,
  eventsWatchFrameSchema,
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { appendEvent, makeJournalReader } from "../../../events/index.js";
import { makeObservationCommitSignal } from "../../../storage/journal/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import { openWebSocket, token } from "../testing/observation-socket.js";
import {
  input,
  observationCapacity,
  withServer,
} from "../testing/server-fixture.js";

/** One journal read scans up to this count of sequences. */
const SCAN_WINDOW_EVENTS = 5000;
const at = "2026-10-30T10:00:00.250Z";
// Kinds with no payload schema of their own accept the empty object these appends carry.
const [kind = "", otherKind = ""] = EVENT_KIND_REGISTRY.filter(
  (registration) => registration.payloadSchema === undefined,
).map((registration) => registration.kind);

const openJournal = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, at);
  return database;
};

let counter = 0;
const append = (
  database: DatabaseSync,
  eventKind = kind,
  payloadJson = "{}",
) => {
  counter += 1;
  appendEvent(database, {
    aggregateId: `s${String(counter)}`,
    aggregateSequence: 1n,
    aggregateType: "session",
    kind: eventKind,
    payloadJson,
    recordedAt: at,
    version: 1,
  });
};

/** Frames of one socket, in order, and the close that ends them. */
const collect = (socket: NodeWS.WebSocket) => {
  const frames: EventsWatchFrame[] = [];
  const waiting: (() => void)[] = [];
  const closed = new Promise<number>((resolve) => {
    socket.once("close", (code) => {
      resolve(code);
    });
  });
  socket.on("message", (data) => {
    frames.push(
      eventsWatchFrameSchema.parse(JSON.parse(String(data)) as unknown),
    );
    waiting.splice(0).forEach((wake) => {
      wake();
    });
  });
  const until = async (
    done: (frames: readonly EventsWatchFrame[]) => boolean,
  ): Promise<readonly EventsWatchFrame[]> => {
    if (done(frames)) return frames;
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
    return until(done);
  };
  return { closed, frames, until };
};

const subscribe = (
  socket: NodeWS.WebSocket,
  parameters: Record<string, unknown> = {},
) => {
  socket.send(
    JSON.stringify({
      authentication: { scheme: "maia.node.bearer/v1", token },
      kind: "subscribe",
      messageId: "watch_request_01",
      operationId: "events.watch",
      parameters,
      protocolVersion: MAIA_PROTOCOL_VERSION,
      schemaVersion: NODE_API_SCHEMA_VERSION,
    }),
  );
};

/** A real journal and commit signal behind a real Node API server. */
const withWatch = <TValue>(
  use: (context: {
    readonly database: DatabaseSync;
    readonly origin: string;
  }) => Promise<TValue>,
): Promise<TValue> => {
  const database = openJournal();
  const journalReader = makeJournalReader({
    database,
    key: Effect.succeed(randomBytes(32)),
    visibleKinds: () => new Set([kind, otherKind]),
  });
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const observationCommits = yield* makeObservationCommitSignal(database);
        const base = input();
        return yield* withServer(
          (origin) => Effect.promise(() => use({ database, origin })),
          {
            ...base,
            database: { ...base.database, journalReader, observationCommits },
          },
        );
      }),
    ),
  );
};

const kinds = (frames: readonly EventsWatchFrame[]) =>
  frames.map((frame) => frame.kind);
const sequences = (frames: readonly EventsWatchFrame[]) =>
  frames.flatMap((frame) =>
    frame.kind === "event" ? frame.data.events.map(({ seq }) => seq) : [],
  );

describe("events.watch", () => {
  it("sends a snapshot, the events kept, then each new event as it commits", async () => {
    await withWatch(async ({ database, origin }) => {
      [1, 2, 3].forEach(() => {
        append(database);
      });
      const socket = await openWebSocket(origin);
      const watch = collect(socket);
      subscribe(socket);
      const first = await watch.until(
        (frames) => sequences(frames).length >= 3,
      );
      expect(first[0]).toMatchObject({
        data: { head: "3", oldest: "1" },
        kind: "snapshot",
      });
      append(database);
      const live = await watch.until((frames) => sequences(frames).length >= 4);
      expect(sequences(live)).toEqual(["1", "2", "3", "4"]);
      socket.close();
    });
  });

  it("resumes from a cursor with no gap and no repeat", async () => {
    await withWatch(async ({ database, origin }) => {
      [1, 2].forEach(() => {
        append(database);
      });
      const early = await openWebSocket(origin);
      const earlyWatch = collect(early);
      subscribe(early);
      const seen = await earlyWatch.until(
        (frames) => sequences(frames).length >= 2,
      );
      const last = seen.at(-1);
      if (last?.kind !== "event") throw new Error("Expected an event frame.");
      early.close();
      [1, 2, 3].forEach(() => {
        append(database);
      });
      const late = await openWebSocket(origin);
      const lateWatch = collect(late);
      subscribe(late, { since: last.data.next });
      const resumed = await lateWatch.until(
        (frames) => sequences(frames).length >= 3,
      );
      expect(sequences(resumed)).toEqual(["3", "4", "5"]);
      late.close();
    });
  });

  it("reaches a match behind more than one scan window of excluded events", async () => {
    await withWatch(async ({ database, origin }) => {
      Array.from({ length: SCAN_WINDOW_EVENTS }).forEach(() => {
        append(database, otherKind);
      });
      append(database);
      const socket = await openWebSocket(origin);
      const watch = collect(socket);
      subscribe(socket, { kinds: [kind] });
      const frames = await watch.until(
        (all) => sequences(all).length > 0 || kinds(all).includes("heartbeat"),
      );
      expect(sequences(frames)).toEqual([String(SCAN_WINDOW_EVENTS + 1)]);
      socket.close();
    });
  }, 20_000);

  it("frees its admission slot when the client closes", async () => {
    await withWatch(async ({ origin }) => {
      const rounds = [1, 2];
      await rounds.reduce(async (previous) => {
        await previous;
        const sockets = await Promise.all(
          Array.from({ length: observationCapacity }, () =>
            openWebSocket(origin),
          ),
        );
        const watches = sockets.map((socket) => {
          const watch = collect(socket);
          subscribe(socket);
          return watch;
        });
        await Promise.all(
          watches.map((watch) =>
            watch.until((frames) => kinds(frames).includes("snapshot")),
          ),
        );
        const closed = watches.map((watch) => watch.closed);
        sockets.forEach((socket) => {
          socket.close();
        });
        await Promise.all(closed);
      }, Promise.resolve());
    });
  }, 30_000);

  it("resets a cursor ahead of the journal and closes", async () => {
    await withWatch(async ({ origin }) => {
      const socket = await openWebSocket(origin);
      const watch = collect(socket);
      subscribe(socket, { since: "99" });
      expect(await watch.closed).toBe(
        NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
      );
      expect(watch.frames).toMatchObject([
        { data: { reason: "position_ahead" }, kind: "reset", terminal: true },
      ]);
    });
  });
});
