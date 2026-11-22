import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import type { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import {
  FLEET_EVENT_KINDS,
  type FleetNode,
  type FleetStreamItem,
  watchFleetEvents,
} from "@maiaos/sdk";
import { Effect, Exit, Scope } from "effect";
import { describe, expect, it } from "vitest";

import { appendEvent, makeJournalReader } from "../../../events/index.js";
import { makeObservationCommitSignal } from "../../../storage/journal/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import { NodeApiServer } from "../index.js";
import { openWebSocket, token } from "../testing/observation-socket.js";
import { input } from "../testing/server-fixture.js";

const at = "2026-11-22T10:00:00.250Z";

type TestNode = {
  readonly append: (from: string, to: string) => void;
  readonly drop: () => Promise<void>;
  readonly origin: string;
};

/** A real journal behind a real Node API server that a test can stop. */
const startNode = (sessionId: string): Promise<TestNode> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const database = new DatabaseSync(":memory:");
      configureDatabase(database);
      applyMigrations(database, LATEST_SCHEMA_VERSION, at);
      const journalReader = makeJournalReader({
        database,
        key: Effect.succeed(randomBytes(32)),
        visibleKinds: () => new Set(FLEET_EVENT_KINDS),
      });
      const scope = yield* Scope.make();
      const observationCommits = yield* makeObservationCommitSignal(
        database,
      ).pipe(Scope.provide(scope));
      const base = input();
      const service = yield* NodeApiServer;
      const server = yield* service
        .acquire({
          ...base,
          database: { ...base.database, journalReader, observationCommits },
        })
        .pipe(Scope.provide(scope));
      let sequence = 0n;
      return {
        append: (from: string, to: string) => {
          sequence += 1n;
          appendEvent(database, {
            aggregateId: sessionId,
            aggregateSequence: sequence,
            aggregateType: "session",
            kind: "session.status.changed",
            payloadJson: JSON.stringify({ from, to }),
            recordedAt: at,
            version: 1,
          });
        },
        drop: () => Effect.runPromise(Scope.close(scope, Exit.void)),
        origin: server.origin,
      };
    }).pipe(Effect.provide(NodeApiServer.layer)),
  );

/** What a relay opened: its sockets, and the cursor each subscription asked from. */
type Wire = {
  readonly since: (string | undefined)[];
  readonly sockets: NodeWS.WebSocket[];
};

/** The platform relay: one WebSocket per subscription, with this Node's credential. */
const relayTo =
  (origin: string, wire: Wire): FleetNode["relay"] =>
  async (subscribe, onEvent) => {
    const socket = await openWebSocket(origin);
    wire.sockets.push(socket);
    wire.since.push(subscribe.parameters.since);
    socket.on("message", (data) => {
      onEvent({ kind: "frame", text: String(data) });
    });
    socket.once("close", () => {
      onEvent({ kind: "closed", reason: "closed" });
    });
    socket.send(
      JSON.stringify({
        ...subscribe,
        authentication: { scheme: "maia.node.bearer/v1", token },
      }),
    );
    return () => {
      socket.close();
    };
  };

/** The items of one iteration, in order, with a way to wait for the one that matters. */
const collect = (stream: AsyncIterable<FleetStreamItem>) => {
  const items: FleetStreamItem[] = [];
  const waiting: (() => void)[] = [];
  const iterator = stream[Symbol.asyncIterator]();
  const pump = async (): Promise<void> => {
    const next = await iterator.next();
    if (next.done === true) return;
    items.push(next.value);
    waiting.splice(0).forEach((wake) => {
      wake();
    });
    await pump();
  };
  void pump();
  const until = async (
    done: (items: readonly FleetStreamItem[]) => boolean,
  ): Promise<readonly FleetStreamItem[]> => {
    if (done(items)) return items;
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
    return until(done);
  };
  return { items, stop: () => iterator.return?.(), until };
};

const statusOf = (item: FleetStreamItem) =>
  item.kind === "event" ? item.event.payload.to : undefined;

const finished =
  (node: string, to: string) => (items: readonly FleetStreamItem[]) =>
    items.some((item) => item.node === node && statusOf(item) === to);

const sequencesOf = (items: readonly FleetStreamItem[], node: string) =>
  items.flatMap((item) =>
    item.kind === "event" && item.node === node ? [item.event.seq] : [],
  );

const unknownOf = (items: readonly FleetStreamItem[], node: string) =>
  items.filter(
    (item) =>
      item.kind === "node" && item.node === node && item.state === "unknown",
  );

describe("fleet events over two real Nodes", () => {
  it("merges both Nodes, resumes a lost connection from its cursor, and shows a dropped Node as unknown while the other goes on", async () => {
    const [a, b] = await Promise.all([
      startNode("session_a"),
      startNode("session_b"),
    ]);
    const wireA: Wire = { since: [], sockets: [] };
    const wireB: Wire = { since: [], sockets: [] };
    let counter = 0;
    a.append("starting", "working");
    b.append("starting", "working");
    const fleet = collect(
      watchFleetEvents(
        [
          { node: "node-a", relay: relayTo(a.origin, wireA) },
          { node: "node-b", relay: relayTo(b.origin, wireB) },
        ],
        {
          newId: () => {
            counter += 1;
            return `request_fleet_${String(counter)}`;
          },
        },
      ),
    );
    try {
      await fleet.until(finished("node-a", "working"));
      await fleet.until(finished("node-b", "working"));

      // A client sees a turn on node-b finish.
      b.append("working", "done");
      await fleet.until(finished("node-b", "done"));

      // The connection to node-b drops; the next event arrives once, from the cursor.
      wireB.sockets.at(-1)?.terminate();
      b.append("done", "idle");
      const resumed = await fleet.until(finished("node-b", "idle"));
      expect(sequencesOf(resumed, "node-b")).toEqual(["1", "2", "3"]);
      expect(wireB.since).toHaveLength(2);
      expect(wireB.since[0]).toBeUndefined();
      expect(wireB.since[1]).toMatch(/^ev1\./);
      expect(unknownOf(resumed, "node-b")).toEqual([]);

      // node-b goes away: it shows unknown, and node-a still delivers.
      await b.drop();
      await fleet.until((items) => unknownOf(items, "node-b").length > 0);
      a.append("working", "done");
      await fleet.until(finished("node-a", "done"));
      expect(sequencesOf(fleet.items, "node-a")).toEqual(["1", "2"]);
      expect(unknownOf(fleet.items, "node-a")).toEqual([]);
    } finally {
      await fleet.stop();
      await a.drop();
    }
  }, 30_000);
});
